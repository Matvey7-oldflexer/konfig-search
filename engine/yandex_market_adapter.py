"""Official Yandex Market / Yandex Distribution API adapter.

Reads credentials strictly from local .env / environment variables (never hardcoded).
Supports checking token status against official documented endpoints:
- Yandex Distribution (affiliate/webmaster): https://distribution.yandex.net/api/v2/
- Yandex Market Partner API v2 (seller/business): https://api.partner.market.yandex.ru/v2/
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any


def load_dotenv(env_path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not env_path.is_file():
        return values
    for raw in env_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        values[k.strip()] = v.strip().strip('"').strip("'")
    return values


class YandexMarketAdapter:
    """Checks official Yandex Market / Distribution token status and sync readiness."""

    def __init__(self, env_path: str | Path):
        self.env_path = Path(env_path)

    def _get_token(self) -> str:
        env_vals = load_dotenv(self.env_path)
        return os.environ.get("YANDEX_MARKET_TOKEN") or env_vals.get("YANDEX_MARKET_TOKEN", "")

    def check_status(self) -> dict[str, Any]:
        token = self._get_token()
        if not token:
            return {
                "configured": False,
                "token_type": None,
                "partner_api": {"ok": False, "detail": "Токен не задан в .env"},
                "distribution_api": {"ok": False, "detail": "Токен не задан в .env"},
                "recommendation": "Добавьте токен в .env (YANDEX_MARKET_TOKEN) или подключите YML-фид.",
            }

        is_api_key = token.startswith("ACMA:")
        token_type = "Yandex Market Api-Key (Seller)" if is_api_key else "Yandex OAuth Token (y0_...)"

        # 1. Check Partner API v2
        p_headers = {"Api-Key": token} if is_api_key else {"Authorization": f"Bearer {token}"}
        partner_res = self._probe("https://api.partner.market.yandex.ru/v2/campaigns", p_headers)

        # 2. Check Distribution API v2 (only relevant for OAuth tokens)
        if is_api_key:
            dist_res = {"ok": False, "code": 0, "detail": "Api-Key предназначен для Partner API продавца, не для Дистрибуции."}
        else:
            dist_res = self._probe(
                "https://distribution.yandex.net/api/v2/links/?format=json",
                {"Authorization": f"OAuth {token}"},
            )

        rec = (
            "Токен активен — можно синхронизировать данные."
            if (partner_res["ok"] or dist_res["ok"])
            else (
                "Токен сохранён в .env, но аккаунт ещё не зарегистрирован в Яндекс Дистрибуции "
                "(distribution.yandex.ru) и у токена нет прав Partner API. "
                "Для полного розничного каталога цен быстрее всего завершить регистрацию на distribution.yandex.ru "
                "или в Admitad (отключив блокировщик рекламы на admitad.ru) и загрузить YML-фид."
            )
        )

        return {
            "configured": True,
            "token_type": token_type,
            "token_masked": f"{token[:6]}...{token[-4:]}" if len(token) > 12 else "***",
            "partner_api": partner_res,
            "distribution_api": dist_res,
            "recommendation": rec,
        }

    @staticmethod
    def _probe(url: str, headers: dict[str, str]) -> dict[str, Any]:
        req = urllib.request.Request(url, headers=headers, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=6) as r:
                body = r.read().decode("utf-8", errors="replace")
                return {"ok": True, "code": r.status, "detail": body[:200]}
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, dict):
                    if "errors" in parsed and parsed["errors"]:
                        msg = parsed["errors"][0].get("message", raw[:180])
                    elif "data" in parsed:
                        msg = str(parsed["data"])
                    else:
                        msg = raw[:180]
                else:
                    msg = raw[:180]
            except Exception:
                msg = raw[:180]
            return {"ok": False, "code": exc.code, "detail": msg}
        except Exception as exc:
            return {"ok": False, "code": 0, "detail": str(exc)}
