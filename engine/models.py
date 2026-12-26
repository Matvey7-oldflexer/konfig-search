"""Typed data models for PC components, multi-store live offers, rich parameters, and build evaluation."""

from __future__ import annotations

from dataclasses import dataclass, field, asdict
from typing import Any, Literal


Category = Literal["cpu", "gpu", "mobo", "ram", "ssd", "psu", "cooler", "case"]
Profile = Literal["gaming", "local_ai", "workstation", "office", "all_round"]
Resolution = Literal["1080p", "1440p", "4k"]
BuildMode = Literal["value", "max_perf", "quiet_upgrade"]


@dataclass(frozen=True)
class StoreOffer:
    """Single verified retail offer for a canonical hardware model in a specific Russian store."""

    store_id: str
    store_name: str
    price: int
    in_stock: bool
    url: str
    raw_title: str = ""
    image_url: str = ""
    verified_at: float = 0.0
    is_live_verified: bool = True

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class Component:
    """Canonical hardware item resolved with its best live verified offer + all multi-store offers."""

    id: str
    category: Category
    name: str
    brand: str
    mpn: str
    price: int
    in_stock: bool
    tier: int  # 1 (entry) .. 5 (flagship)
    specs: dict[str, Any] = field(default_factory=dict)
    benchmarks: dict[str, float] = field(default_factory=dict)
    url: str = ""
    store: str = ""
    store_id: str = ""
    raw_title: str = ""
    image_url: str = ""
    verified_at: float = 0.0
    offers: list[dict[str, Any]] = field(default_factory=list)
    is_trap: bool = False  # Strictly test metadata; NEVER read by solver logic
    analytics: dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        if d.get("analytics") is None:
            d.pop("analytics", None)
        return d


UNLIMITED_BUDGET_RUB = 1_000_000_000


@dataclass(frozen=True)
class UserRequest:
    """Comprehensive user configuration parameters driving the PC solver."""

    budget: int = 160_000
    budget_unlimited: bool = False
    profile: Profile = "gaming"
    resolution: Resolution = "1440p"
    city: str = "kamensk"
    store_filter: str = "all"  # "all" or specific store_id

    # Deep task sub-parameters
    target_hz: int = 144  # 60 | 144 | 240
    game_genre: str = "mixed"  # "esports" | "aaa" | "mixed"
    ai_focus: str = "llm"  # "llm" | "image_video" | "training"
    work_focus: str = "video"  # "video" | "3d" | "dev"
    office_focus: str = "compact"  # "compact" | "multitask" | "upgradeable"

    # Hardware preference filters
    prefer_cuda: bool = True
    ray_tracing: bool = False
    min_vram_gb: int = 0   # 0 = auto
    min_ram_gb: int = 0    # 0 = auto
    min_ssd_gb: int = 0    # 0 = auto
    cpu_brand: str = "any"          # "any" | "amd" | "intel"
    gpu_brand: str = "any"          # "any" | "nvidia" | "amd"
    ram_type_pref: str = "any"      # "any" | "ddr5" | "ddr4"
    form_factor_pref: str = "any"   # "any" | "matx" | "atx"
    cooler_pref: str = "any"        # "any" | "air" | "aio"
    need_wifi: bool = False
    quiet_priority: bool = False
    include_delivery: bool = False
    pinned_ids: dict[str, str] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "UserRequest":
        raw_b = data.get("budget", 160_000)
        is_unlimited = bool(data.get("budget_unlimited")) or raw_b in ("unlimited", 0, "0")
        if is_unlimited:
            budget = UNLIMITED_BUDGET_RUB
        else:
            try:
                parsed_b = int(raw_b)
            except (TypeError, ValueError):
                parsed_b = 160_000
            budget = max(1, min(UNLIMITED_BUDGET_RUB, parsed_b))

        profile = str(data.get("profile", "gaming") or "gaming")
        if profile not in ("gaming", "local_ai", "workstation", "office", "all_round"):
            profile = "gaming"

        resolution = str(data.get("resolution", "1440p") or "1440p")
        if resolution not in ("1080p", "1440p", "4k"):
            resolution = "1440p"

        target_hz = int(data.get("target_hz", 144) or 144)
        if target_hz not in (60, 144, 240):
            target_hz = 144

        game_genre = str(data.get("game_genre", "mixed") or "mixed").lower()
        if game_genre not in ("esports", "aaa", "mixed"):
            game_genre = "mixed"

        ai_focus = str(data.get("ai_focus", "llm") or "llm").lower()
        if ai_focus not in ("llm", "image_video", "training"):
            ai_focus = "llm"

        work_focus = str(data.get("work_focus", "video") or "video").lower()
        if work_focus not in ("video", "3d", "dev"):
            work_focus = "video"

        office_focus = str(data.get("office_focus", "compact") or "compact").lower()
        if office_focus not in ("compact", "multitask", "upgradeable"):
            office_focus = "compact"

        cpu_brand = str(data.get("cpu_brand", "any") or "any").lower()
        if cpu_brand not in ("any", "amd", "intel"):
            cpu_brand = "any"

        gpu_brand = str(data.get("gpu_brand", "any") or "any").lower()
        if gpu_brand not in ("any", "nvidia", "amd"):
            gpu_brand = "any"

        ram_type_pref = str(data.get("ram_type_pref", "any") or "any").lower()
        if ram_type_pref not in ("any", "ddr5", "ddr4"):
            ram_type_pref = "any"

        form_factor_pref = str(data.get("form_factor_pref", "any") or "any").lower()
        if form_factor_pref not in ("any", "matx", "atx"):
            form_factor_pref = "any"

        cooler_pref = str(data.get("cooler_pref", "any") or "any").lower()
        if cooler_pref not in ("any", "air", "aio"):
            cooler_pref = "any"

        min_vram = int(data.get("min_vram_gb", 0) or 0)
        min_ram = int(data.get("min_ram_gb", 0) or 0)
        min_ssd = int(data.get("min_ssd_gb", 0) or 0)
        store_filter = str(data.get("store_filter", "all") or "all").strip().lower()
        pinned = data.get("pinned_ids") or {}
        if not isinstance(pinned, dict):
            pinned = {}

        return cls(
            budget=budget,
            budget_unlimited=is_unlimited,
            profile=profile,  # type: ignore[arg-type]
            resolution=resolution,  # type: ignore[arg-type]
            city=str(data.get("city", "kamensk") or "kamensk"),
            store_filter=store_filter,
            target_hz=target_hz,
            game_genre=game_genre,
            ai_focus=ai_focus,
            work_focus=work_focus,
            office_focus=office_focus,
            prefer_cuda=bool(data.get("prefer_cuda", True)),
            ray_tracing=bool(data.get("ray_tracing", False)),
            min_vram_gb=min_vram,
            min_ram_gb=min_ram,
            min_ssd_gb=min_ssd,
            cpu_brand=cpu_brand,
            gpu_brand=gpu_brand,
            ram_type_pref=ram_type_pref,
            form_factor_pref=form_factor_pref,
            cooler_pref=cooler_pref,
            need_wifi=bool(data.get("need_wifi", False)),
            quiet_priority=bool(data.get("quiet_priority", False)),
            include_delivery=bool(data.get("include_delivery", False)),
            pinned_ids={str(k): str(v) for k, v in pinned.items() if v},
        )


@dataclass
class CompatibilityIssue:
    """Single hard error or soft warning for a build."""

    severity: Literal["error", "warning"]
    code: str
    title: str
    detail: str
    categories: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class BalanceDiagnostics:
    """Explainable balance and compatibility metrics."""

    balance_index: float  # 0..100 overall harmony score
    cpu_gpu_ratio: float
    ideal_cpu_gpu_ratio: float
    cpu_gpu_status: str
    gpu_budget_share_pct: float
    cpu_budget_share_pct: float
    peak_power_w: int
    psu_wattage_w: int
    psu_load_pct: float
    psu_tier_label: str
    vrm_status: str
    cooler_status: str
    pcie_status: str
    ram_status: str
    airflow_status: str
    clearance_status: str
    performance_estimate: str
    target_gpu_score: float = 0.0
    target_cpu_score: float = 0.0
    heatmap_z: float = 0.0
    corridor_gap: float = 0.0
    warnings: list[CompatibilityIssue] = field(default_factory=list)
    errors: list[CompatibilityIssue] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["warnings"] = [w.to_dict() for w in self.warnings]
        d["errors"] = [e.to_dict() for e in self.errors]
        return d


@dataclass
class EvaluatedBuild:
    """Complete evaluated PC build with multi-store breakdown, delivery, power/noise, and diagnostics."""

    mode: BuildMode
    mode_title: str
    mode_subtitle: str
    parts: dict[str, Component | None]
    total_price: int
    budget_diff: int
    performance_score: float
    core_score: float
    value_score: float
    reliability_score: float
    upgradability_score: float
    part_scores: dict[str, float]
    diagnostics: BalanceDiagnostics
    explanations: list[str]
    part_reasons: dict[str, str]
    store_summary: dict[str, Any] = field(default_factory=dict)
    delivery: dict[str, Any] = field(default_factory=dict)
    power_profile: dict[str, Any] = field(default_factory=dict)
    upgrade_plan: dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "mode": self.mode,
            "mode_title": self.mode_title,
            "mode_subtitle": self.mode_subtitle,
            "parts": {k: (v.to_dict() if v else None) for k, v in self.parts.items()},
            "total_price": self.total_price,
            "budget_diff": self.budget_diff,
            "performance_score": round(self.performance_score, 1),
            "core_score": round(self.core_score, 1),
            "value_score": round(self.value_score, 1),
            "reliability_score": round(self.reliability_score, 1),
            "upgradability_score": round(self.upgradability_score, 1),
            "part_scores": {k: round(v, 1) for k, v in self.part_scores.items()},
            "diagnostics": self.diagnostics.to_dict(),
            "explanations": self.explanations,
            "part_reasons": self.part_reasons,
            "store_summary": self.store_summary,
            "delivery": self.delivery,
            "power_profile": self.power_profile,
        }
        if self.upgrade_plan is not None:
            out["upgrade_plan"] = self.upgrade_plan
        return out
