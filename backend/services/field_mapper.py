"""
Deterministic field-label -> profile-path matcher.

Loads data/field_aliases.json (the single source of truth for alias phrases —
the extension's content-script mapper is a JS port of this same file, fetched
once per session via GET /api/extension/field-aliases) and matches a scanned
form field's label against it.

Matching is intentionally simple and explainable (no LLM, no embeddings) since
these are the "easy" high-confidence field types the extension should resolve
without a network round trip.
"""
from __future__ import annotations

import json
import os
import re
from functools import lru_cache
from typing import Any

_ALIASES_PATH = os.path.join(os.path.dirname(__file__), "..", "data", "field_aliases.json")
_ALIASES_PATH = os.path.normpath(_ALIASES_PATH)


@lru_cache(maxsize=1)
def load_aliases() -> list[dict]:
    with open(_ALIASES_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def normalize_label(label: str) -> str:
    """Lowercase, strip punctuation/asterisks, collapse whitespace."""
    label = label.lower()
    label = re.sub(r"[*:]", "", label)
    label = re.sub(r"[^a-z0-9/\s-]", " ", label)
    label = re.sub(r"\s+", " ", label).strip()
    return label


def _token_set(text: str) -> set[str]:
    return set(t for t in re.split(r"[\s/-]+", text) if t)


def match_field_to_profile_path(label: str, name: str = "", field_id: str = "") -> tuple[str, float] | None:
    """
    Match a field's label (plus optional name/id hints) to a dotted profile path.
    Returns (profile_path, confidence) or None if nothing scores above threshold.
    """
    candidates = [label, name, field_id]
    normalized_candidates = [normalize_label(c) for c in candidates if c]
    if not any(normalized_candidates):
        return None

    best_path: str | None = None
    best_score = 0.0

    for entry in load_aliases():
        for alias in entry["aliases"]:
            for norm in normalized_candidates:
                score = _score_match(norm, alias)
                if score > best_score:
                    best_score = score
                    best_path = entry["profile_path"]

    if best_path is not None and best_score >= 0.6:
        return best_path, best_score
    return None


def _score_match(label_norm: str, alias: str) -> float:
    if not label_norm:
        return 0.0
    if label_norm == alias:
        return 1.0
    if alias in label_norm:
        # Longer alias matches relative to label length score higher.
        return 0.85 + 0.1 * (len(alias) / max(len(label_norm), 1))
    if label_norm in alias:
        return 0.75
    label_tokens = _token_set(label_norm)
    alias_tokens = _token_set(alias)
    if not label_tokens or not alias_tokens:
        return 0.0
    overlap = label_tokens & alias_tokens
    jaccard = len(overlap) / len(label_tokens | alias_tokens)
    return jaccard if jaccard >= 0.6 else 0.0


def get_profile_value(profile: dict, path: str) -> Any:
    """
    Resolve a dotted profile path (e.g. 'identity.first_name' or
    'work_history.0.company') against a profile dict (as returned by
    ProfileData.model_dump()). Returns None if the path doesn't resolve
    (e.g. work_history is empty).
    """
    node: Any = profile
    for part in path.split("."):
        if isinstance(node, list):
            try:
                idx = int(part)
            except ValueError:
                return None
            if idx >= len(node):
                return None
            node = node[idx]
        elif isinstance(node, dict):
            if part not in node:
                return None
            node = node[part]
        else:
            return None
    return node
