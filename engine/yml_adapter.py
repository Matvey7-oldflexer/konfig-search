"""Official Partner YML/XML feed adapter (Citilink / Admitad / Yandex Market format).

Uses streaming xml.etree.ElementTree.iterparse so large YML feeds (100+ MB)
consume minimal RAM and update only changed price/stock deltas in CatalogStore.
"""

from __future__ import annotations

import io
import re
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from .catalog_store import CatalogStore
from .live_stores import RawStoreListing, matches_canonical_model


def _normalize_tokens(text: str) -> set[str]:
    cleaned = re.sub(r"[^a-zа-я0-9+]+", " ", text.lower())
    stop = {"процессор", "видеокарта", "материнская", "плата", "оперативная", "память", "блок", "питания", "ssd", "oem", "box"}
    return {tok for tok in cleaned.split() if len(tok) >= 2 and tok not in stop}


class CitilinkYmlAdapter:
    """Ingests standard Russian YML/XML retail partner feeds."""

    def __init__(self, store: CatalogStore):
        self.store = store

    def _match_hardware_id(
        self,
        vendor_code: str,
        name: str,
        mpn_index: dict[str, str],
        name_tokens_index: list[tuple[str, set[str]]],
    ) -> str | None:
        # 1. Exact MPN / Part Number match (fast & authoritative)
        vc = vendor_code.strip().upper()
        if vc and vc in mpn_index:
            return mpn_index[vc]

        # 2. Fallback token overlap match (Jaccard >= 0.65)
        offer_tokens = _normalize_tokens(name)
        if not offer_tokens:
            return None
        best_id = None
        best_score = 0.0
        for hw_id, ref_tokens in name_tokens_index:
            if not ref_tokens:
                continue
            inter = len(offer_tokens & ref_tokens)
            union = len(offer_tokens | ref_tokens)
            score = inter / union if union else 0.0
            if score > best_score:
                best_score = score
                best_id = hw_id
        return best_id if best_score >= 0.65 else None

    def sync_from_xml_bytes(
        self,
        xml_bytes: bytes,
        city_query: str = "kamensk",
        source_label: str = "citilink_yml",
    ) -> dict[str, Any]:
        mpn_index = self.store.get_mpn_index()
        name_tokens_index = [
            (hw_id, _normalize_tokens(hw_name))
            for hw_id, hw_name in self.store.get_name_index()
        ]
        raw_models = self.store.get_raw_models()

        shop_name = "Ситилинк (YML-фид)"
        parsed_offers: list[dict[str, Any]] = []

        stream = io.BytesIO(xml_bytes)
        for event, elem in ET.iterparse(stream, events=("end",)):
            tag = elem.tag.split("}")[-1]
            if tag == "name" and elem.text and shop_name == "Ситилинк (YML-фид)":
                # First <name> inside <shop> before <offers>
                pass
            if tag == "company" and elem.text:
                shop_name = f"{elem.text.strip()} (YML-фид)"
            elif tag == "offer":
                available = elem.attrib.get("available", "true").lower() == "true"
                price_el = elem.find("price")
                name_el = elem.find("name")
                vc_el = elem.find("vendorCode")
                url_el = elem.find("url")

                if price_el is not None and price_el.text:
                    try:
                        price = int(round(float(price_el.text.strip())))
                    except ValueError:
                        price = 0
                    if price > 0:
                        vendor_code = (vc_el.text or "").strip() if vc_el is not None else ""
                        name = (name_el.text or "").strip() if name_el is not None else ""
                        url = (url_el.text or "").strip() if url_el is not None else ""
                        hw_id = self._match_hardware_id(
                            vendor_code, name, mpn_index, name_tokens_index
                        )
                        if not hw_id:
                            for m in raw_models:
                                tmp_lst = RawStoreListing(
                                    store_id=source_label,
                                    store_name=shop_name,
                                    category=m["category"],
                                    raw_title=name,
                                    price=price,
                                    in_stock=available,
                                    url=url,
                                )
                                if matches_canonical_model(tmp_lst, m):
                                    hw_id = m["id"]
                                    break
                        parsed_offers.append(
                            {
                                "hardware_id": hw_id,
                                "price": price,
                                "in_stock": available,
                                "url": url,
                                "raw_name": name,
                            }
                        )
                elem.clear()

        return self.store.apply_offer_deltas(
            city_query=city_query,
            store_name=shop_name,
            offers=parsed_offers,
            source_label=source_label,
        )

    def sync_from_file(self, path: str | Path, city_query: str = "kamensk") -> dict[str, Any]:
        p = Path(path)
        return self.sync_from_xml_bytes(
            p.read_bytes(), city_query=city_query, source_label=p.name
        )
