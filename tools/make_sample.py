"""Generate a made-up Claude Code session in the real .jsonl format.

Writes prototype/sample/sample-session.jsonl and a .js wrapper so the
prototype works when opened straight from disk (file:// can't fetch).

    python3 tools/make_sample.py
"""
import json
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "prototype" / "sample"
START = datetime(2026, 11, 26, 10, 0, 0, tzinfo=timezone.utc)
SESSION = str(uuid.UUID(int=42))
CWD = "/Users/dev/projects/star-dash"

records = []
_tool_n = 0
_last_uuid = None


def _base(kind, t):
    global _last_uuid
    u = str(uuid.uuid4())
    rec = {
        "parentUuid": _last_uuid, "isSidechain": False, "userType": "external",
        "cwd": CWD, "sessionId": SESSION, "version": "2.0.0", "type": kind,
        "uuid": u, "timestamp": (START + timedelta(seconds=t)).isoformat().replace("+00:00", "Z"),
    }
    _last_uuid = u
    return rec


def prompt(t, text):
    rec = _base("user", t)
    rec["message"] = {"role": "user", "content": text}
    records.append(rec)


def assistant(t, block, stop_reason=None):
    rec = _base("assistant", t)
    rec["message"] = {"id": "msg_" + uuid.uuid4().hex[:20], "type": "message", "role": "assistant",
                      "model": "claude-sonnet-4-5", "content": [block], "stop_reason": stop_reason}
    records.append(rec)


def think(t, text):
    assistant(t, {"type": "thinking", "thinking": text, "signature": ""})


def say(t, text, final=False):
    # final: Claude's last message of the turn; real logs mark it "end_turn".
    assistant(t, {"type": "text", "text": text}, "end_turn" if final else None)


def tool(t, name, inp, result_t, result, error=False):
    global _tool_n
    _tool_n += 1
    tid = f"toolu_{_tool_n:04d}" + uuid.uuid4().hex[:12]
    assistant(t, {"type": "tool_use", "id": tid, "name": name, "input": inp})
    rec = _base("user", result_t)
    rec["message"] = {"role": "user", "content": [
        {"type": "tool_result", "tool_use_id": tid, "content": result, "is_error": error}]}
    records.append(rec)


# ---- the session --------------------------------------------------------
prompt(0, "The player clips through walls when dashing. Can you fix it and add a test?")
think(2.5, "Clipping during a dash usually means the dash moves the player further in one frame "
           "than the wall is thick, so collision never sees an overlap. Let me find the dash code first.")
say(5, "I'll start by finding where dash movement is handled.")
tool(6, "Grep", {"pattern": "dash", "path": "src"}, 6.6,
     "src/player.ts:41:  dash() {\nsrc/player.ts:88:    if (this.dashing)\nsrc/input.ts:17:  Shift: 'dash',")
tool(7.5, "Read", {"file_path": f"{CWD}/src/player.ts"}, 8.0, "1  import { World } from './world'\n...")
think(10, "Found it. dash() sets velocity to 1800 px/s and integrate() does pos += vel * dt with no sweep. "
          "At 60 fps that is 30 px per frame, and walls are 16 px thick, so the player tunnels straight "
          "through. Options: substep the movement, or a swept AABB test. Substepping matches the existing "
          "collision code and is the smallest change.")
say(17, "The dash moves **30 px per frame** but walls are only 16 px thick, so the overlap check never fires. "
        "I'll split dash movement into substeps no larger than half the player's width.")
tool(20, "Edit", {"file_path": f"{CWD}/src/player.ts"}, 20.6, "The file src/player.ts has been updated.")
say(23.5, "Now a regression test so this can't quietly come back.")
tool(24.5, "Write", {"file_path": f"{CWD}/test/dash.test.ts"}, 25.0, "File created successfully")
# Long gap before the result: looks like a permission prompt to the game.
tool(26, "Bash", {"command": "npm test -- dash", "description": "Run dash tests"}, 37,
     "FAIL test/dash.test.ts\n  ● player stops at wall during dash\n    Expected x <= 84, received 92", error=True)
think(38.5, "Off by 8 px. The substep loop handles whole steps but the leftover remainder moves the player "
            "without a collision check, and that last partial step is enough to cross the wall edge.")
tool(42.5, "Edit", {"file_path": f"{CWD}/src/player.ts"}, 43.0, "The file src/player.ts has been updated.")
say(48, "Dash tests pass. Running the full suite and lint.")
tool(49, "Bash", {"command": "npm run lint"}, 51.5,
     "src/collision.ts\n  42:7  error  'overlap' is assigned a value but never used  no-unused-vars", error=True)
tool(54.5, "Bash", {"command": "npm run lint && npm test"}, 60, "41 passed")
think(62.5, "The dash speed lives in config, so someone could raise it later. Substeps are sized from the "
            "player width, not the speed, so faster dashes just take more substeps. That holds up.")
say(65, "Fixed. Dashes now move in substeps no larger than half the player's width, with a collision check "
        "after every step including the remainder.\n\n- Added test/dash.test.ts (walls of 8, 16 and 32 px)\n"
        "- All 41 tests and lint pass", final=True)

OUT.mkdir(parents=True, exist_ok=True)
jsonl = "\n".join(json.dumps(r, ensure_ascii=False) for r in records) + "\n"
(OUT / "sample-session.jsonl").write_text(jsonl)
(OUT / "sample-session.js").write_text(
    "// Generated by tools/make_sample.py — do not edit by hand.\n"
    f"window.TI_SAMPLE_JSONL = {json.dumps(jsonl, ensure_ascii=False)};\n")
print(f"{len(records)} records")
