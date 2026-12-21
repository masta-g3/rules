#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "PyYAML>=6.0,<7",
# ]
# ///

import argparse
import json
import re
import sys
from datetime import date
from pathlib import Path
from typing import Any, NoReturn

import yaml


class SafeYAMLLoader(yaml.SafeLoader):
    pass


SafeYAMLLoader.yaml_implicit_resolvers = {
    key: [(tag, regexp) for tag, regexp in resolvers if tag != "tag:yaml.org,2002:timestamp"]
    for key, resolvers in yaml.SafeLoader.yaml_implicit_resolvers.copy().items()
}


ID_PATTERN = re.compile(r"^(?P<epic>.+)-(?P<num>\d+)$")
CONTROL_CHAR_PATTERN = re.compile(r"[\x00-\x1f\x7f]")
INVALID_ID_CHARACTERS = {"?", "#", "%"}
STATUSES = {"pending", "in_progress", "done", "abandoned", "superseded"}
MUTABLE_STATUSES = STATUSES - {"done"}
DEFAULT_FEATURES_FILE = "agent-work/features.yaml"
PLAN_DIR = "agent-work/plans"
MAX_ID_CHARS = 80
EPIC_TARGET = 8
MAX_TITLE_CHARS = 32
MAX_SUBTITLE_CHARS = 64
MAX_DESCRIPTION_CHARS = 240
REGISTER_FIELDS = {"epic", "status", "title", "subtitle", "description", "priority", "created_at", "depends_on", "plan_file", "discovered_from", "references"}


COMMAND_SPECS = {
    "epics": {
        "summary": "List epic prefixes derived from tracked feature IDs.",
        "arguments": [
            {"name": "--file", "required": False, "type": "path", "default": DEFAULT_FEATURES_FILE},
            {"name": "--output", "required": False, "type": "text|json", "default": "text"},
        ],
        "output_modes": ["text", "json"],
    },
    "next-id": {
        "summary": "Allocate the next sequential tracked ID for an epic.",
        "arguments": [
            {"name": "epic", "required": True, "type": "string"},
            {"name": "--file", "required": False, "type": "path", "default": DEFAULT_FEATURES_FILE},
            {"name": "--output", "required": False, "type": "text|json", "default": "text"},
        ],
        "output_modes": ["text", "json"],
    },
    "register": {
        "summary": "Append a new feature object with the next sequential tracked ID for an epic.",
        "arguments": [
            {"name": "--json", "required": True, "type": "json-object"},
            {"name": "--file", "required": False, "type": "path", "default": DEFAULT_FEATURES_FILE},
            {"name": "--dry-run", "required": False, "type": "flag", "default": False},
            {"name": "--output", "required": False, "type": "text|json", "default": "text"},
        ],
        "output_modes": ["text", "json"],
    },
    "normalize": {
        "summary": "Remove redundant epic and empty/null fields without inventing content.",
        "arguments": [
            {"name": "--file", "required": False, "type": "path", "default": DEFAULT_FEATURES_FILE},
            {"name": "--dry-run", "required": False, "type": "flag", "default": False},
            {"name": "--output", "required": False, "type": "text|json", "default": "text"},
        ],
        "output_modes": ["text", "json"],
    },
    "next": {
        "summary": "Select the next actionable feature, preferring in-progress work first.",
        "arguments": [
            {"name": "--epic", "required": False, "type": "string"},
            {"name": "--file", "required": False, "type": "path", "default": DEFAULT_FEATURES_FILE},
            {"name": "--output", "required": False, "type": "text|json|id", "default": "text"},
        ],
        "output_modes": ["text", "json", "id"],
    },
    "get": {
        "summary": "Show one tracked feature by ID, including persisted fields.",
        "arguments": [
            {"name": "feature_id", "required": True, "type": "tracked-id"},
            {"name": "--ignore-case", "required": False, "type": "flag"},
            {"name": "--file", "required": False, "type": "path", "default": DEFAULT_FEATURES_FILE},
            {"name": "--output", "required": False, "type": "text|json", "default": "text"},
        ],
        "output_modes": ["text", "json"],
    },
    "create": {
        "summary": "Append a new feature object to agent-work/features.yaml",
        "arguments": [
            {"name": "--json", "required": True, "type": "json-object"},
            {"name": "--file", "required": False, "type": "path", "default": DEFAULT_FEATURES_FILE},
            {"name": "--dry-run", "required": False, "type": "flag", "default": False},
            {"name": "--output", "required": False, "type": "text|json", "default": "text"},
        ],
        "output_modes": ["text", "json"],
    },
    "update": {
        "summary": "Patch a tracked feature. V1 supports status and plan_file only.",
        "arguments": [
            {"name": "feature_id", "required": True, "type": "tracked-id"},
            {"name": "--json", "required": True, "type": "json-object"},
            {"name": "--file", "required": False, "type": "path", "default": DEFAULT_FEATURES_FILE},
            {"name": "--dry-run", "required": False, "type": "flag", "default": False},
            {"name": "--output", "required": False, "type": "text|json", "default": "text"},
        ],
        "output_modes": ["text", "json"],
    },
    "complete": {
        "summary": "Finalize a tracked feature with an archived plan path.",
        "arguments": [
            {"name": "feature_id", "required": True, "type": "tracked-id"},
            {"name": "--plan-file", "required": True, "type": "path"},
            {"name": "--file", "required": False, "type": "path", "default": DEFAULT_FEATURES_FILE},
            {"name": "--dry-run", "required": False, "type": "flag", "default": False},
            {"name": "--output", "required": False, "type": "text|json", "default": "text"},
        ],
        "output_modes": ["text", "json"],
    },
    "describe": {
        "summary": "Describe the helper contract or a specific command.",
        "arguments": [
            {"name": "command", "required": False, "type": "command"},
            {"name": "--output", "required": False, "type": "text|json", "default": "text"},
        ],
        "output_modes": ["text", "json"],
    },
}


def fail(message: str, code: int = 1) -> NoReturn:
    print(message, file=sys.stderr)
    raise SystemExit(code)


def load_features(path_str: str) -> list[dict]:
    path = Path(path_str)
    if not path.is_file():
        fail(f"features file not found: {path_str}")

    with path.open() as handle:
        data = yaml.load(handle, Loader=SafeYAMLLoader)

    if data is None:
        return []
    if not isinstance(data, list):
        fail(f"features file must contain a top-level sequence: {path_str}")
    if not all(isinstance(item, dict) for item in data):
        fail(f"features file must contain mapping entries: {path_str}")
    return data


def save_features(path_str: str, data: list[dict]) -> None:
    path = Path(path_str)
    with path.open("w") as handle:
        yaml.dump(data, handle, default_flow_style=False, sort_keys=False)


def sort_key(feature: dict) -> tuple[int, str, str]:
    priority = feature.get("priority")
    if isinstance(priority, bool):
        priority_value = int(priority)
    elif isinstance(priority, int):
        priority_value = priority
    elif isinstance(priority, str) and priority.isdigit():
        priority_value = int(priority)
    else:
        priority_value = 999
    return (
        priority_value,
        str(feature.get("created_at") or ""),
        str(feature.get("id") or ""),
    )


def require_feature(data: list[dict], feature_id: str) -> dict:
    for feature in data:
        if feature.get("id") == feature_id:
            return feature
    fail(f"feature not found in features.yaml: {feature_id}")


def ensure_plain_text(name: str, value: str) -> str:
    if CONTROL_CHAR_PATTERN.search(value):
        fail(f"{name} contains control characters")
    return value


def normalize_text(name: str, value: str, max_chars: int) -> str:
    value = " ".join(ensure_plain_text(name, value).split())
    if not value:
        fail(f"{name} must not be empty")
    if len(value) > max_chars:
        fail(f"{name} must be at most {max_chars} characters")
    return value


def ensure_tracked_id(feature_id: str) -> str:
    ensure_plain_text("feature id", feature_id)
    if len(feature_id) > MAX_ID_CHARS:
        fail(f"feature id must be at most {MAX_ID_CHARS} characters")
    if any(char in feature_id for char in INVALID_ID_CHARACTERS):
        fail(f"invalid feature id: {feature_id}")
    if not ID_PATTERN.match(feature_id):
        fail(f"invalid tracked feature id: {feature_id}")
    return feature_id


def ensure_epic(epic: str) -> str:
    epic = ensure_plain_text("epic", epic)
    if not epic.strip():
        fail("epic must not be empty")
    if any(char in epic for char in INVALID_ID_CHARACTERS):
        fail(f"invalid epic: {epic}")
    return epic


def ensure_status(status: str) -> str:
    status = ensure_plain_text("status", status)
    if status not in MUTABLE_STATUSES:
        valid = ", ".join(sorted(MUTABLE_STATUSES))
        fail(
            f"invalid status for update: {status}. valid values: {valid}. "
            "use complete for done, e.g. features_yaml.sh complete <feature-id> "
            "--plan-file agent-work/history/<feature-id>.md"
        )
    return status


def ensure_plan_path(path_str: str, *, require_existing: bool) -> str:
    path_str = ensure_plain_text("plan file", path_str)
    path = Path(path_str)
    if require_existing and not path.is_file():
        fail(f"archive file not found: {path_str}")
    return path_str


def parse_json_object(raw: str, *, value_name: str) -> dict:
    if raw == "-":
        raw = sys.stdin.read()
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        fail(f"invalid {value_name}: {exc}")
    if not isinstance(payload, dict):
        fail(f"{value_name} must decode to a JSON object")
    return payload


def feature_details(feature: dict) -> dict[str, Any]:
    details = {
        "id": feature.get("id"),
        "priority": feature.get("priority"),
        "depends_on": feature.get("depends_on", []) or [],
        "title": feature.get("title"),
        "subtitle": feature.get("subtitle"),
        "description": feature.get("description") or feature.get("title") or "(no description)",
    }
    if "status" in feature:
        details["status"] = feature.get("status")
    if "plan_file" in feature:
        details["plan_file"] = feature.get("plan_file")
    return details


def next_feature_id(data: list[dict], epic: str) -> str:
    max_id = 0
    for feature in data:
        feature_id = feature.get("id")
        if not isinstance(feature_id, str):
            continue
        match = ID_PATTERN.match(feature_id)
        if not match or match.group("epic") != epic:
            continue
        max_id = max(max_id, int(match.group("num")))
    return f"{epic}-{max_id + 1:03d}"


def warn_epic_size(data: list[dict], feature_id: str) -> None:
    epic = feature_id.rsplit("-", 1)[0]
    count = sum(
        1 for feature in data
        if isinstance(feature.get("id"), str) and (match := ID_PATTERN.match(feature["id"]))
        and match.group("epic") == epic
    )
    if count >= EPIC_TARGET:
        print(
            f"Warning: {epic} already has {count} tickets (target: {EPIC_TARGET}). "
            f"Consider a focused new epic before adding {feature_id}.",
            file=sys.stderr,
        )


def validate_new_feature(payload: dict, *, command: str) -> str:
    feature_id = payload.get("id")
    if not isinstance(feature_id, str):
        fail(f"{command} payload must include string field: id")
    ensure_tracked_id(feature_id)
    status = payload.get("status")
    if isinstance(status, str) and status not in STATUSES:
        valid = ", ".join(sorted(STATUSES))
        fail(f"invalid status in {command} payload: {status}. valid values: {valid}")
    if "plan_file" in payload and payload["plan_file"] is not None:
        if not isinstance(payload["plan_file"], str):
            fail(f"{command} payload field plan_file must be a string or null")
        ensure_plan_path(payload["plan_file"], require_existing=False)
    return feature_id


def append_feature(path_str: str, payload: dict, *, command: str, dry_run: bool) -> dict[str, Any]:
    feature_id = validate_new_feature(payload, command=command)
    data = load_features(path_str)
    if any(feature.get("id") == feature_id for feature in data):
        fail(f"feature already exists in features.yaml: {feature_id}")

    warn_epic_size(data, feature_id)
    result = dict(payload)
    if not dry_run:
        data.append(result)
        save_features(path_str, data)

    return {
        "command": command,
        "changed": not dry_run,
        "dry_run": dry_run,
        "feature": feature_details(result),
    }


def create_feature(path_str: str, payload: dict, *, dry_run: bool) -> dict[str, Any]:
    return append_feature(path_str, payload, command="create", dry_run=dry_run)


def register_feature(path_str: str, payload: dict, *, dry_run: bool) -> dict[str, Any]:
    if "id" in payload:
        fail("register payload must not include id; it is generated from epic")
    if "steps" in payload:
        fail("register payload must not include steps; use the Markdown plan checklist")
    extra = sorted(set(payload) - REGISTER_FIELDS)
    if extra:
        fail(f"unsupported register field(s): {', '.join(extra)}")
    epic = payload.get("epic")
    if not isinstance(epic, str):
        fail("register payload must include string field: epic")
    epic = ensure_epic(epic)
    required_text = {"title": (1, 3, MAX_TITLE_CHARS), "subtitle": (4, 6, MAX_SUBTITLE_CHARS)}
    clean: dict[str, Any] = {}
    for field, (minimum, maximum, chars) in required_text.items():
        value = payload.get(field)
        if not isinstance(value, str):
            fail(f"register payload must include string field: {field}")
        value = normalize_text(field, value, chars)
        words = value.split()
        if not minimum <= len(words) <= maximum:
            fail(f"{field} must contain {minimum}–{maximum} words")
        clean[field] = value
    description = payload.get("description")
    if not isinstance(description, str):
        fail("register payload must include string field: description")
    description = normalize_text("description", description, MAX_DESCRIPTION_CHARS)
    if len(re.findall(r"[.!?](?=\s|$)", description)) > 1:
        fail("description must be one sentence")
    priority = payload.get("priority")
    if not isinstance(priority, int) or isinstance(priority, bool):
        fail("register payload must include integer field: priority")

    status = payload.get("status", "pending")
    if not isinstance(status, str) or status not in STATUSES:
        fail("register status must be a valid status string")
    created_at = payload.get("created_at") or date.today().isoformat()
    if not isinstance(created_at, str):
        fail("register created_at must be a date string")

    data = load_features(path_str)
    result = {
        "id": next_feature_id(data, epic),
        "status": status,
        **clean,
        "description": description,
        "priority": priority,
        "created_at": created_at,
    }
    for field in ("depends_on", "plan_file", "discovered_from", "references"):
        value = payload.get(field)
        if value not in (None, "", []):
            result[field] = value
    validate_new_feature(result, command="register")

    if any(feature.get("id") == result["id"] for feature in data):
        fail(f"feature already exists in features.yaml: {result['id']}")
    warn_epic_size(data, result["id"])
    if not dry_run:
        data.append(result)
        save_features(path_str, data)

    return {
        "command": "register",
        "changed": not dry_run,
        "dry_run": dry_run,
        "feature": feature_details(result),
    }


def normalize_features(path_str: str, *, dry_run: bool) -> dict[str, Any]:
    data = load_features(path_str)
    normalized = []
    for feature in data:
        normalized.append({key: value for key, value in feature.items() if key != "epic" and value not in (None, "", [])})
    changed = normalized != data
    if changed and not dry_run:
        save_features(path_str, normalized)
    return {"command": "normalize", "changed": changed, "dry_run": dry_run, "normalized": len(data)}


def validate_patch(patch: dict) -> dict[str, Any]:
    allowed_keys = {"status", "plan_file"}
    extra_keys = sorted(set(patch) - allowed_keys)
    if extra_keys:
        supported = ", ".join(sorted(allowed_keys))
        fail(f"unsupported update field(s): {', '.join(extra_keys)}. supported fields: {supported}")
    if not patch:
        fail("update payload must not be empty")

    clean_patch: dict[str, Any] = {}
    if "status" in patch:
        status = patch["status"]
        if not isinstance(status, str):
            fail("update field status must be a string")
        clean_patch["status"] = ensure_status(status)
    if "plan_file" in patch:
        plan_file = patch["plan_file"]
        if plan_file is None:
            clean_patch["plan_file"] = None
        elif isinstance(plan_file, str):
            clean_patch["plan_file"] = ensure_plan_path(plan_file, require_existing=False)
        else:
            fail("update field plan_file must be a string or null")
    return clean_patch


def update_feature(path_str: str, feature_id: str, patch: dict, *, dry_run: bool) -> dict[str, Any]:
    feature_id = ensure_tracked_id(feature_id)
    clean_patch = validate_patch(patch)
    data = load_features(path_str)
    feature = require_feature(data, feature_id)
    changed_fields = sorted(key for key, value in clean_patch.items() if feature.get(key) != value)
    updated = dict(feature)
    updated.update(clean_patch)

    if not dry_run and changed_fields:
        for key in changed_fields:
            feature[key] = clean_patch[key]
        save_features(path_str, data)

    return {
        "command": "update",
        "changed": bool(changed_fields) and not dry_run,
        "dry_run": dry_run,
        "feature": feature_details(updated),
        "updated_fields": changed_fields,
    }


def complete_feature(
    path_str: str, feature_id: str, archive_path: str, *, dry_run: bool
) -> dict[str, Any]:
    feature_id = ensure_tracked_id(feature_id)
    archive_path = ensure_plan_path(archive_path, require_existing=True)
    data = load_features(path_str)
    feature = require_feature(data, feature_id)

    updated = dict(feature)
    updated["status"] = "done"
    updated["completed_at"] = date.today().isoformat()
    updated["plan_file"] = archive_path
    updated.pop("spec_file", None)

    if not dry_run:
        feature["status"] = updated["status"]
        feature["completed_at"] = updated["completed_at"]
        feature["plan_file"] = archive_path
        feature.pop("spec_file", None)
        save_features(path_str, data)

    return {
        "command": "complete",
        "changed": not dry_run,
        "dry_run": dry_run,
        "feature": {
            **feature_details(updated),
            "completed_at": updated["completed_at"],
        },
    }


def get_feature(path_str: str, feature_id: str, *, ignore_case: bool = False) -> dict[str, Any]:
    feature_id = ensure_tracked_id(feature_id)
    data = load_features(path_str)
    if ignore_case:
        matches = [row["id"] for row in data if isinstance(row.get("id"), str) and row["id"].lower() == feature_id.lower()]
        if len(matches) > 1:
            fail(f"ambiguous feature id: {feature_id}")
        if matches:
            feature_id = matches[0]
    feature = require_feature(data, feature_id)
    return {"command": "get", "feature": dict(feature)}


def list_epics(path_str: str) -> dict[str, Any]:
    data = load_features(path_str)
    epics = {
        match.group("epic")
        for feature in data
        if isinstance(feature.get("id"), str) and (match := ID_PATTERN.match(feature["id"]))
    }
    return {"command": "epics", "epics": sorted(epics)}


def next_id(path_str: str, epic: str) -> dict[str, Any]:
    epic = ensure_epic(epic)
    data = load_features(path_str)
    feature_id = next_feature_id(data, epic)
    warn_epic_size(data, feature_id)
    return {"command": "next-id", "epic": epic, "next_id": feature_id}


def filter_by_epic(data: list[dict], epic_filter: str | None) -> list[dict]:
    if not epic_filter:
        return data
    prefix = f"{epic_filter}-"
    return [feature for feature in data if str(feature.get("id", "")).startswith(prefix)]


def select_next_feature(path_str: str, epic_filter: str | None) -> dict[str, Any]:
    if epic_filter:
        ensure_epic(epic_filter)

    path = Path(path_str)
    if not path.is_file():
        return {
            "command": "next",
            "epic": epic_filter,
            "recommended": None,
            "suggested_plan_file": None,
            "in_progress": [],
            "ready": [],
            "blocked": [],
            "pending_count": 0,
            "missing_file": True,
        }

    data = load_features(path_str)
    scoped = filter_by_epic(data, epic_filter)
    resolved = {feature.get("id") for feature in data if feature.get("status") == "done"}

    in_progress = sorted(
        [feature for feature in scoped if feature.get("status") == "in_progress"],
        key=sort_key,
    )
    ready = sorted(
        [
            feature
            for feature in scoped
            if feature.get("status") == "pending"
            and all(dep in resolved for dep in feature.get("depends_on", []) or [])
        ],
        key=sort_key,
    )

    blocked = []
    for feature in scoped:
        if feature.get("status") != "pending":
            continue
        deps = feature.get("depends_on", []) or []
        missing = [str(dep) for dep in deps if dep not in resolved]
        if missing:
            blocked.append((feature, missing))
    blocked.sort(key=lambda item: sort_key(item[0]))

    recommended = in_progress[0] if in_progress else (ready[0] if ready else None)
    blocked_details = []
    for feature, missing in blocked:
        details = feature_details(feature)
        details["missing_dependencies"] = missing
        blocked_details.append(details)

    return {
        "command": "next",
        "epic": epic_filter,
        "recommended": recommended.get("id") if recommended else None,
        "suggested_plan_file": f"{PLAN_DIR}/{recommended['id']}.md" if recommended else None,
        "in_progress": [feature_details(feature) for feature in in_progress],
        "ready": [feature_details(feature) for feature in ready],
        "blocked": blocked_details,
        "pending_count": sum(1 for feature in scoped if feature.get("status") == "pending"),
        "missing_file": False,
    }


def describe_command(command_name: str | None) -> dict[str, Any]:
    if command_name:
        if command_name not in COMMAND_SPECS:
            valid = ", ".join(sorted(COMMAND_SPECS))
            fail(
                f"unknown command for describe: {command_name}. "
                f"describe expects one of: {valid}. "
                f"To inspect a feature, use: features_yaml.sh get {command_name} --output json"
            )
        return {
            "entrypoint": "skills/_lib/features_yaml.sh",
            "implementation": "skills/_lib/features_yaml.py",
            "note": "Use features_yaml.sh as the supported entrypoint.",
            "target_command": command_name,
            **COMMAND_SPECS[command_name],
        }

    commands = []
    for name in sorted(COMMAND_SPECS):
        commands.append({"name": name, **COMMAND_SPECS[name]})
    return {
        "entrypoint": "skills/_lib/features_yaml.sh",
        "implementation": "skills/_lib/features_yaml.py",
        "note": "Use features_yaml.sh as the supported entrypoint.",
        "commands": commands,
    }


def emit_json(result: dict[str, Any]) -> None:
    print(json.dumps(result, indent=2, sort_keys=False))


def emit_text(result: dict[str, Any]) -> None:
    command = result["command"]
    if command == "epics":
        for epic in result["epics"]:
            print(epic)
        return

    if command == "next-id":
        print(result["next_id"])
        return

    if command == "get":
        feature = result["feature"]
        status = feature.get("status") or "-"
        print(f"{feature.get('id')} [{status}]")
        for key in ("title", "subtitle", "priority", "depends_on", "plan_file", "description"):
            if key not in feature:
                continue
            value = feature[key]
            if isinstance(value, list):
                value = ", ".join(str(item) for item in value) or "none"
            print(f"{key}: {value}")
        return

    if command == "next":
        if result.get("missing_file"):
            print(f"No {DEFAULT_FEATURES_FILE} found. Initialize the project with /project-init or create the file with [].")
            return

        recommended = result["recommended"]
        if recommended is None:
            epic_context = f"epic {result['epic']}" if result["epic"] else "all features"
            print(
                f"No ready features in {epic_context}. "
                f"{result['pending_count']} pending, {len(result['blocked'])} blocked by unresolved dependencies."
            )
            if result["blocked"]:
                print()
                print("BLOCKED")
                for feature in result["blocked"][:3]:
                    print(
                        f"- {feature['id']} -> waiting on "
                        f"{', '.join(feature['missing_dependencies'])}"
                    )
                remaining = len(result["blocked"]) - 3
                if remaining > 0:
                    print(f"... {remaining} more blocked")
            return

        print("IN PROGRESS")
        if not result["in_progress"]:
            print("none")
        else:
            for feature in result["in_progress"]:
                print(
                    f"- {feature['id']} (priority {feature['priority'] or '-'}): "
                    f"{feature['description']}"
                )

        print()
        print("READY OPTIONS")
        if not result["ready"]:
            print("none")
        else:
            for index, feature in enumerate(result["ready"][:3], start=1):
                deps = feature["depends_on"]
                deps_text = "none" if not deps else ", ".join(str(dep) for dep in deps)
                print(
                    f"{index}. {feature['id']} (priority {feature['priority'] or '-'}, "
                    f"deps: {deps_text})"
                )
                print(f"   {feature['description']}")

        print()
        print("RECOMMENDED NEXT")
        print(recommended)
        print(f"Suggested plan file: {result['suggested_plan_file']}")
        return

    if command == "normalize":
        print(f"Normalized {result['normalized']} feature records" if result["changed"] else "No normalization changes")
        return

    if command in {"create", "register", "update", "complete"}:
        action = {
            "create": "created",
            "register": "created",
            "update": "updated",
            "complete": "completed",
        }[command]
        prefix = "Dry run:" if result["dry_run"] else action.capitalize() + ":"
        print(f"{prefix} {result['feature']['id']}")
        return

    if command == "describe":
        if "target_command" in result:
            print(f"{result['target_command']}: {result['summary']}")
            print(f"Entrypoint: {result['entrypoint']}")
            print(f"Output: {', '.join(result['output_modes'])}")
            for argument in result["arguments"]:
                requirement = "required" if argument["required"] else "optional"
                default = argument.get("default")
                suffix = "" if default is None else f" (default: {default})"
                print(
                    f"- {argument['name']} [{argument['type']}, {requirement}]{suffix}"
                )
            return

        print(f"Entrypoint: {result['entrypoint']}")
        print(result["note"])
        for command_spec in result["commands"]:
            print(f"- {command_spec['name']}: {command_spec['summary']}")
        return

    fail(f"no text emitter for command: {command}")


def emit_id(result: dict[str, Any]) -> None:
    if result["command"] != "next":
        fail("--output id is only supported for the next command")
    if result.get("missing_file"):
        raise SystemExit(1)
    recommended = result["recommended"]
    if recommended is None:
        raise SystemExit(1)
    print(recommended)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Repo-local helper for deterministic agent-work/features.yaml operations."
    )
    parser.add_argument("--file", dest="global_file", default=argparse.SUPPRESS)
    parser.add_argument(
        "--output",
        dest="global_output",
        default=argparse.SUPPRESS,
        choices=("text", "json", "id"),
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    file_parent = argparse.ArgumentParser(add_help=False)
    file_parent.add_argument("--file", default=argparse.SUPPRESS)

    read_output_parent = argparse.ArgumentParser(add_help=False)
    read_output_parent.add_argument(
        "--output", default=argparse.SUPPRESS, choices=("text", "json")
    )

    mutation_parent = argparse.ArgumentParser(add_help=False)
    mutation_parent.add_argument(
        "--output", default=argparse.SUPPRESS, choices=("text", "json")
    )
    mutation_parent.add_argument("--dry-run", action="store_true")

    epics = subparsers.add_parser("epics", parents=[file_parent, read_output_parent])
    epics.set_defaults(handler=handle_epics)

    next_id_parser = subparsers.add_parser("next-id", parents=[file_parent, read_output_parent])
    next_id_parser.add_argument("epic")
    next_id_parser.set_defaults(handler=handle_next_id)

    normalize = subparsers.add_parser("normalize", parents=[file_parent, mutation_parent])
    normalize.set_defaults(handler=handle_normalize)

    next_parser = subparsers.add_parser("next", parents=[file_parent])
    next_parser.add_argument("--epic")
    next_parser.add_argument(
        "--output", default=argparse.SUPPRESS, choices=("text", "json", "id")
    )
    next_parser.set_defaults(handler=handle_next)

    get = subparsers.add_parser(
        "get",
        parents=[file_parent, read_output_parent],
        description="Show one tracked feature by ID, including persisted fields.",
        epilog="""Examples:
  features_yaml.sh get tui-002
  features_yaml.sh get tui-002 --output json
""",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    get.add_argument("feature_id")
    get.add_argument("--ignore-case", action="store_true", help="Match a unique ID regardless of case.")
    get.set_defaults(handler=handle_get)

    create = subparsers.add_parser(
        "create",
        parents=[file_parent, mutation_parent],
        description="Append a new feature object. Use --json - to read the payload from stdin.",
        epilog="""Examples:
  features_yaml.sh create --json '{"id":"tui-002","status":"pending"}'
  echo '{"id":"tui-002","status":"pending"}' | features_yaml.sh create --json - --output json
""",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    create.add_argument("--json", required=True)
    create.set_defaults(handler=handle_create)

    register = subparsers.add_parser(
        "register",
        parents=[file_parent, mutation_parent],
        description="Append a new feature object with the next ID for an epic. Use --json - to read the payload from stdin.",
        epilog="""Examples:
  features_yaml.sh register --json '{"epic":"tui","title":"Table filters","subtitle":"Filter visible rows by field","description":"User can filter table rows by field.","priority":2}'
  echo '{"epic":"tui","title":"Table filters","subtitle":"Filter visible rows by field","description":"User can filter table rows by field.","priority":2}' | features_yaml.sh register --json - --output json
""",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    register.add_argument("--json", required=True)
    register.set_defaults(handler=handle_register)

    update = subparsers.add_parser(
        "update",
        parents=[file_parent, mutation_parent],
        description="Patch a tracked feature. Supported fields: status, plan_file.",
        epilog="""Examples:
  features_yaml.sh update tui-002 --json '{"plan_file":"agent-work/plans/tui-002.md"}'
  echo '{"status":"in_progress"}' | features_yaml.sh update tui-002 --json - --output json
""",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    update.add_argument("feature_id")
    update.add_argument("--json", required=True)
    update.set_defaults(handler=handle_update)

    complete = subparsers.add_parser(
        "complete",
        parents=[file_parent, mutation_parent],
        description="Finalize a tracked feature with an archived plan path.",
        epilog="""Examples:
  features_yaml.sh complete tui-002 --plan-file agent-work/history/20260521_tui-002.md
  features_yaml.sh complete tui-002 --plan-file agent-work/history/20260521_tui-002.md --output json
""",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    complete.add_argument("feature_id")
    complete.add_argument("--plan-file", required=True)
    complete.set_defaults(handler=handle_complete)

    describe = subparsers.add_parser(
        "describe",
        description="Describe the helper contract or a specific helper command.",
        epilog="""Examples:
  features_yaml.sh describe
  features_yaml.sh describe update
  features_yaml.sh get tui-002 --output json
""",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    describe.add_argument("describe_command", nargs="?")
    describe.add_argument("--output", default=argparse.SUPPRESS, choices=("text", "json"))
    describe.set_defaults(handler=handle_describe)

    return parser


def handle_epics(args: argparse.Namespace) -> dict[str, Any]:
    return list_epics(args.file)


def handle_next_id(args: argparse.Namespace) -> dict[str, Any]:
    return next_id(args.file, args.epic)


def handle_normalize(args: argparse.Namespace) -> dict[str, Any]:
    return normalize_features(args.file, dry_run=args.dry_run)


def handle_next(args: argparse.Namespace) -> dict[str, Any]:
    return select_next_feature(args.file, args.epic)


def handle_get(args: argparse.Namespace) -> dict[str, Any]:
    return get_feature(args.file, args.feature_id, ignore_case=args.ignore_case)


def handle_create(args: argparse.Namespace) -> dict[str, Any]:
    payload = parse_json_object(args.json, value_name="create payload")
    return create_feature(args.file, payload, dry_run=args.dry_run)


def handle_register(args: argparse.Namespace) -> dict[str, Any]:
    payload = parse_json_object(args.json, value_name="register payload")
    return register_feature(args.file, payload, dry_run=args.dry_run)


def handle_update(args: argparse.Namespace) -> dict[str, Any]:
    patch = parse_json_object(args.json, value_name="update payload")
    return update_feature(args.file, args.feature_id, patch, dry_run=args.dry_run)


def handle_complete(args: argparse.Namespace) -> dict[str, Any]:
    return complete_feature(args.file, args.feature_id, args.plan_file, dry_run=args.dry_run)


def handle_describe(args: argparse.Namespace) -> dict[str, Any]:
    return {"command": "describe", **describe_command(args.describe_command)}


def main(argv: list[str]) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    args.file = getattr(args, "file", getattr(args, "global_file", DEFAULT_FEATURES_FILE))
    args.output = getattr(args, "output", getattr(args, "global_output", "text"))
    result = args.handler(args)

    if args.output == "json":
        emit_json(result)
    elif args.output == "id":
        emit_id(result)
    else:
        emit_text(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
