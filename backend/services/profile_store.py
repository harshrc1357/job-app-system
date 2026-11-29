"""
Candidate profile storage — a single structured profile row (SQLite `profile`
table via db.py), seeded on first run from a JSON file on disk so real
personal data never lives in source code.

default_profile() reads backend/data/profile_seed.local.json (gitignored —
holds your real data) and falls back to backend/data/profile_seed.example.json
(tracked — placeholder data) if the local file hasn't been created yet. Copy
the example file to profile_seed.local.json and fill in your real details to
use this for yourself.
"""
from __future__ import annotations

import os

import db
from models import ProfileData

_DATA_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data"
)
_LOCAL_SEED_PATH = os.path.join(_DATA_DIR, "profile_seed.local.json")
_EXAMPLE_SEED_PATH = os.path.join(_DATA_DIR, "profile_seed.example.json")


def default_profile() -> ProfileData:
    seed_path = _LOCAL_SEED_PATH if os.path.exists(_LOCAL_SEED_PATH) else _EXAMPLE_SEED_PATH
    with open(seed_path, "r", encoding="utf-8") as f:
        return ProfileData.model_validate_json(f.read())


async def get_profile() -> ProfileData:
    raw = await db.get_profile_json()
    if raw is None:
        profile = default_profile()
        await db.save_profile_json(profile.model_dump_json())
        return profile
    return ProfileData.model_validate_json(raw)


async def save_profile(profile: ProfileData) -> None:
    await db.save_profile_json(profile.model_dump_json())
