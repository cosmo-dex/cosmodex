import type { DebugVariantSeed } from './types';

const PY_WORKER = `import io
import json
import os
import sys
import traceback

sys.path.insert(0, os.getcwd())
_proto_fd = os.dup(3)
os.close(3)
_proto = os.fdopen(_proto_fd, "w", encoding="utf-8", buffering=1)
_stdin = sys.stdin
sys.stdin = io.StringIO()

import booking_engine as _mod


def _send(payload):
    _proto.write(json.dumps(payload) + "\\n")
    _proto.flush()


def _dispatch(action, inp):
    if action == "normalize_pair":
        return {
            "gold": _mod.normalize_tier(inp["raw"]),
            "nil": _mod.normalize_tier(None),
        }
    eng = _mod.BookingEngine()
    if action == "book_single":
        return eng.book_slot(inp["room"], inp["s"], inp["e"])
    if action == "book_two":
        return {
            "first": eng.book_slot(inp["r1"], inp["s1"], inp["e1"]),
            "second": eng.book_slot(inp["r2"], inp["s2"], inp["e2"]),
        }
    if action == "book_three_invalid":
        return {
            "zeroLen": eng.book_slot("room-A", inp["s1"], inp["e1"]),
            "negStart": eng.book_slot("room-A", inp["s2"], inp["e2"]),
            "gt24": eng.book_slot("room-A", inp["s3"], inp["e3"]),
        }
    if action == "book_isolate":
        return {
            "a1": eng.book_slot(inp["r1"], inp["s1"], inp["e1"]),
            "b1": eng.book_slot(inp["r2"], inp["s1"], inp["e1"]),
            "aOverlap": eng.book_slot(inp["r1"], inp["s2"], inp["e2"]),
        }
    if action == "refund_dyn":
        return eng.calculate_refund_cents(inp["paid"], inp["tier"], inp["hours"])
    if action == "refund_pair":
        return {
            "r1": eng.calculate_refund_cents(inp["paid"], inp["t1"], inp["h1"]),
            "r2": eng.calculate_refund_cents(inp["paid"], inp["t2"], inp["h2"]),
        }
    raise ValueError(f"Unknown action: {action}")


def _main():
    for line in _stdin:
        line = line.strip()
        if not line:
            continue
        req = json.loads(line)
        req_id = req.get("id", "")
        try:
            _send({"id": req_id, "ok": True, "value": _dispatch(req["action"], req.get("input") or {})})
        except Exception as exc:
            frames = [f for f in traceback.extract_tb(exc.__traceback__) if "__cdx_worker" not in f.filename]
            if frames:
                formatted = ["Traceback (most recent call last):"]
                for f in frames:
                    fname = os.path.basename(f.filename)
                    formatted.append(f'  File "{fname}", line {f.lineno}, in {f.name}')
                    if f.line:
                        formatted.append(f"    {f.line}")
                formatted.append(f"{type(exc).__name__}: {exc}")
                short_err = "\\n".join(formatted)
            else:
                short_err = f"{type(exc).__name__}: {exc}"
            _send({"id": req_id, "ok": False, "error": short_err})


if __name__ == "__main__":
    _main()
`;

const JS_WORKER = `const fs = require('node:fs');
const readline = require('node:readline');
const _writeSync = fs.writeSync.bind(fs);
const _jsonStringify = JSON.stringify.bind(JSON);
const mod = require('./booking_engine.js');

function send(obj) {
  _writeSync(3, _jsonStringify(obj) + '\\n');
}

function dispatch(action, inp) {
  if (action === 'normalize_pair') {
    return {
      gold: mod.normalizeTier(inp.raw),
      nil: mod.normalizeTier(null),
    };
  }
  const eng = new mod.BookingEngine();
  if (action === 'book_single') {
    return eng.bookSlot(inp.room, inp.s, inp.e);
  }
  if (action === 'book_two') {
    return {
      first: eng.bookSlot(inp.r1, inp.s1, inp.e1),
      second: eng.bookSlot(inp.r2, inp.s2, inp.e2),
    };
  }
  if (action === 'book_three_invalid') {
    return {
      zeroLen: eng.bookSlot('room-A', inp.s1, inp.e1),
      negStart: eng.bookSlot('room-A', inp.s2, inp.e2),
      gt24: eng.bookSlot('room-A', inp.s3, inp.e3),
    };
  }
  if (action === 'book_isolate') {
    return {
      a1: eng.bookSlot(inp.r1, inp.s1, inp.e1),
      b1: eng.bookSlot(inp.r2, inp.s1, inp.e1),
      aOverlap: eng.bookSlot(inp.r1, inp.s2, inp.e2),
    };
  }
  if (action === 'refund_dyn') {
    return eng.calculateRefundCents(inp.paid, inp.tier, inp.hours);
  }
  if (action === 'refund_pair') {
    return {
      r1: eng.calculateRefundCents(inp.paid, inp.t1, inp.h1),
      r2: eng.calculateRefundCents(inp.paid, inp.t2, inp.h2),
    };
  }
  throw new Error('Unknown action: ' + action);
}

const iface = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
iface.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let reqId = '';
  try {
    const req = JSON.parse(trimmed);
    if (typeof req.id === 'string') reqId = req.id;
    send({ id: reqId, ok: true, value: dispatch(req.action, req.input || {}) });
  } catch (err) {
    const rawLines = err && err.stack ? String(err.stack).split('\\n') : [String(err)];
    const stackLine = rawLines
      .filter((l, i) => i === 0 || (!l.includes('__cdx_worker') && !l.includes('node:internal') && !l.includes('node:readline') && !l.includes('(node:')))
      .slice(0, 6)
      .map((l) => l.replace(/\\/tmp\\/runs\\/[^/\\s):]+\\//g, ''))
      .join('\\n');
    send({ id: reqId, ok: false, error: stackLine });
  }
});
`;

const CPP_WORKER = `#include "booking_engine.cpp"

#include <iostream>
#include <string>
#include <unistd.h>

namespace cdx_worker {
  static int& protoFd() {
    static int fd = -1;
    return fd;
  }

  static void initProtoFd() {
    if (protoFd() < 0) {
      int duped = ::dup(3);
      if (duped >= 0) {
        ::close(3);
        protoFd() = duped;
      } else {
        protoFd() = 3;
      }
    }
  }

  static void writeReply(const std::string& line) {
    int fd = protoFd() >= 0 ? protoFd() : 3;
    std::string out = line + "\\n";
    ssize_t off = 0, len = static_cast<ssize_t>(out.size());
    while (off < len) {
      ssize_t w = ::write(fd, out.data() + off, static_cast<std::size_t>(len - off));
      if (w <= 0) break;
      off += w;
    }
  }

  static std::string escJson(const std::string& s) {
    std::string out;
    for (char c : s) {
      if (c == '\\\\') out += "\\\\\\\\";
      else if (c == '"') out += "\\\\\\"";
      else if (c == '\\n' || c == '\\r') out += ' ';
      else out += c;
    }
    return out;
  }

  static std::string getString(const std::string& j, const std::string& key, const std::string& fallback = "") {
    std::string needle = "\\"" + key + "\\"";
    auto p = j.find(needle);
    if (p == std::string::npos) return fallback;
    p = j.find(':', p + needle.size());
    if (p == std::string::npos) return fallback;
    auto q1 = j.find('"', p + 1);
    if (q1 == std::string::npos) return fallback;
    std::string res;
    for (std::size_t i = q1 + 1; i < j.size(); ++i) {
      if (j[i] == '\\\\' && i + 1 < j.size()) { res += j[++i]; continue; }
      if (j[i] == '"') break;
      res += j[i];
    }
    return res;
  }

  static int getInt(const std::string& j, const std::string& key, int fallback = 0) {
    std::string needle = "\\"" + key + "\\"";
    auto p = j.find(needle);
    if (p == std::string::npos) return fallback;
    p = j.find(':', p + needle.size());
    if (p == std::string::npos) return fallback;
    ++p;
    while (p < j.size() && (j[p] == ' ' || j[p] == '\\t')) ++p;
    std::size_t end = p;
    if (end < j.size() && j[end] == '-') ++end;
    while (end < j.size() && j[end] >= '0' && j[end] <= '9') ++end;
    if (end == p) return fallback;
    return std::stoi(j.substr(p, end - p));
  }

  static std::string b(bool v) { return v ? "true" : "false"; }

  static std::string dispatch(const std::string& action, const std::string& line) {
    if (action == "normalize_pair") {
      return "{\\"gold\\":\\"" + escJson(BookingEngine::normalizeTier(getString(line, "raw")))
        + "\\",\\"nil\\":\\"" + escJson(BookingEngine::normalizeTier("")) + "\\"}";
    }
    BookingEngine eng;
    if (action == "book_single") {
      return b(eng.bookSlot(getString(line, "room", "room-A"), getInt(line, "s"), getInt(line, "e")));
    }
    if (action == "book_two") {
      bool first = eng.bookSlot(getString(line, "r1", "room-A"), getInt(line, "s1"), getInt(line, "e1"));
      bool second = eng.bookSlot(getString(line, "r2", "room-A"), getInt(line, "s2"), getInt(line, "e2"));
      return "{\\"first\\":" + b(first) + ",\\"second\\":" + b(second) + "}";
    }
    if (action == "book_three_invalid") {
      bool a = eng.bookSlot("room-A", getInt(line, "s1"), getInt(line, "e1"));
      bool c = eng.bookSlot("room-A", getInt(line, "s2"), getInt(line, "e2"));
      bool d = eng.bookSlot("room-A", getInt(line, "s3"), getInt(line, "e3"));
      return "{\\"zeroLen\\":" + b(a) + ",\\"negStart\\":" + b(c) + ",\\"gt24\\":" + b(d) + "}";
    }
    if (action == "book_isolate") {
      bool a1 = eng.bookSlot(getString(line, "r1", "room-A"), getInt(line, "s1"), getInt(line, "e1"));
      bool b1 = eng.bookSlot(getString(line, "r2", "room-B"), getInt(line, "s1"), getInt(line, "e1"));
      bool a2 = eng.bookSlot(getString(line, "r1", "room-A"), getInt(line, "s2"), getInt(line, "e2"));
      return "{\\"a1\\":" + b(a1) + ",\\"b1\\":" + b(b1) + ",\\"aOverlap\\":" + b(a2) + "}";
    }
    if (action == "refund_dyn") {
      return std::to_string(eng.calculateRefundCents(getInt(line, "paid"), getString(line, "tier"), getInt(line, "hours")));
    }
    if (action == "refund_pair") {
      int r1 = eng.calculateRefundCents(getInt(line, "paid"), getString(line, "t1"), getInt(line, "h1"));
      int r2 = eng.calculateRefundCents(getInt(line, "paid"), getString(line, "t2"), getInt(line, "h2"));
      return "{\\"r1\\":" + std::to_string(r1) + ",\\"r2\\":" + std::to_string(r2) + "}";
    }
    throw std::runtime_error("Unknown action: " + action);
  }
}

int main() {
  cdx_worker::initProtoFd();
  std::string line;
  while (std::getline(std::cin, line)) {
    if (line.empty()) continue;
    std::string reqId = cdx_worker::getString(line, "id");
    try {
      std::string action = cdx_worker::getString(line, "action");
      cdx_worker::writeReply("{\\"id\\":\\"" + cdx_worker::escJson(reqId) + "\\",\\"ok\\":true,\\"value\\":" + cdx_worker::dispatch(action, line) + "}");
    } catch (const std::exception& e) {
      cdx_worker::writeReply("{\\"id\\":\\"" + cdx_worker::escJson(reqId) + "\\",\\"ok\\":false,\\"error\\":\\"" + cdx_worker::escJson(e.what()) + "\\"}");
    } catch (...) {
      cdx_worker::writeReply("{\\"id\\":\\"" + cdx_worker::escJson(reqId) + "\\",\\"ok\\":false,\\"error\\":\\"Unknown exception\\"}");
    }
  }
  return 0;
}
`;

export const BOOKING_ENGINE_EXTRA_VARIANTS: DebugVariantSeed[] = [
  {
    language: 'python',
    filename: 'booking_engine.py',
    description:
      'Fix BookingEngine in booking_engine.py so room slot initialization in book_slot, half-open intervals_overlap checks, tier normalization/comparison, and calculate_refund_cents calculations pass every public and hidden test without crashing.',
    workerFilename: '__cdx_worker.py',
    workerCode: PY_WORKER,
    timeLimitSec: 4,
    memoryLimitMb: 128,
    baselinePassed: 3,
    bugCount: 4,
    starterCode: `"""
booking_engine.py - Room slot scheduler and refund calculator.
Keep class name BookingEngine and public method signatures unchanged.
"""

from typing import Dict, List, Optional, Tuple


def normalize_tier(tier: Optional[str]) -> str:
    """Normalize membership tier string to uppercase ("STANDARD" if None/blank)."""
    if not tier or not tier.strip():
        return "STANDARD"
    return tier.strip().upper()


def is_valid_slot(start_hour: int, end_hour: int) -> bool:
    """Validate half-open booking window [start_hour, end_hour) within [0, 24]."""
    return start_hour >= 0 and end_hour <= 24 and start_hour < end_hour


def intervals_overlap(start_a: int, end_a: int, start_b: int, end_b: int) -> bool:
    """
    Half-open intervals [start_a, end_a) and [start_b, end_b) overlap iff
    start_a < end_b and start_b < end_a. Back-to-back slots do NOT overlap.
    """
    return start_a <= end_b and start_b <= end_a


class BookingEngine:
    def __init__(self) -> None:
        self._room_bookings: Dict[str, List[Tuple[int, int]]] = {}

    def book_slot(self, room_id: Optional[str], start_hour: int, end_hour: int) -> bool:
        """Reserve [start_hour, end_hour) in room_id if valid and free of overlap."""
        if not room_id or not room_id.strip() or not is_valid_slot(start_hour, end_hour):
            return False

        slots = self._room_bookings.get(room_id)
        for existing_start, existing_end in slots:
            if intervals_overlap(start_hour, end_hour, existing_start, existing_end):
                return False

        slots.append((start_hour, end_hour))
        return True

    def get_booking_count(self, room_id: str) -> int:
        """Return number of booked slots for a given room."""
        slots = self._room_bookings.get(room_id)
        return 0 if slots is None else len(slots)

    def calculate_refund_cents(self, paid_cents: int, tier: Optional[str], hours_before_start: int) -> int:
        """
        Compute cancellation refund in cents:
        - >= 48h before start: 100% refund for all tiers
        - >= 24h before start for GOLD tier: 100% refund
        - >= 12h before start: 50% refund
        - < 12h or paid_cents <= 0: 0
        """
        if paid_cents <= 0 or hours_before_start < 12:
            return 0

        normalized = normalize_tier(tier)

        if hours_before_start >= 48:
            return paid_cents

        if normalized == "gold" and hours_before_start >= 24:
            return paid_cents

        if hours_before_start >= 12:
            return paid_cents * (50 // 100)

        return 0
`,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: normalizeTier_handles_whitespace_and_null -> GOLD
[FAIL] Case 2: bookSlot_initializes_new_room -> TypeError: 'NoneType' object is not iterable
[FAIL] Case 3: intervalsOverlap_allows_back_to_back -> TypeError: 'NoneType' object is not iterable`,
    symptoms: [
      'Booking the first slot for any room crashes because the room list is uninitialized',
      'Back-to-back bookings like [10,12) and [12,14) are falsely flagged as overlapping',
      'GOLD tier 24h refund check fails to match normalized tier strings',
      '50% cancellation refund at >= 12h truncates to 0 cents',
    ],
    publicExamples: [
      {
        index: 1,
        name: 'normalizeTier_handles_whitespace_and_null',
        input: `normalize_tier("  gold ")\nnormalize_tier(None)`,
        expected: '"GOLD"\n"STANDARD"',
      },
      {
        index: 2,
        name: 'bookSlot_initializes_new_room',
        input: `eng = BookingEngine()\neng.book_slot("room-A", 10, 12)`,
        expected: 'true',
      },
      {
        index: 3,
        name: 'intervalsOverlap_allows_back_to_back',
        input: `eng = BookingEngine()\neng.book_slot("room-A", 10, 12)\neng.book_slot("room-A", 12, 14)`,
        expected: 'true\ntrue',
      },
    ],
  },
  {
    language: 'javascript',
    filename: 'booking_engine.js',
    description:
      'Fix BookingEngine in booking_engine.js so room slot initialization in bookSlot, half-open intervalsOverlap checks, tier normalization/comparison, and calculateRefundCents calculations pass every public and hidden test without crashing.',
    workerFilename: '__cdx_worker.js',
    workerCode: JS_WORKER,
    timeLimitSec: 4,
    memoryLimitMb: 128,
    baselinePassed: 3,
    bugCount: 4,
    starterCode: `/**
 * booking_engine.js - Room slot scheduler and refund calculator.
 * Keep class/function names and exports unchanged.
 */

function normalizeTier(tier) {
  if (!tier || !String(tier).trim()) {
    return 'STANDARD';
  }
  return String(tier).trim().toUpperCase();
}

function isValidSlot(startHour, endHour) {
  return startHour >= 0 && endHour <= 24 && startHour < endHour;
}

/**
 * Half-open intervals [startA, endA) and [startB, endB) overlap iff
 * startA < endB && startB < endA. Back-to-back slots do NOT overlap.
 */
function intervalsOverlap(startA, endA, startB, endB) {
  return startA <= endB && startB <= endA;
}

class BookingEngine {
  constructor() {
    this.roomBookings = new Map();
  }

  /**
   * Reserve [startHour, endHour) in roomId if valid and free of overlap.
   */
  bookSlot(roomId, startHour, endHour) {
    if (!roomId || !String(roomId).trim() || !isValidSlot(startHour, endHour)) {
      return false;
    }

    const slots = this.roomBookings.get(roomId);
    for (const [existingStart, existingEnd] of slots) {
      if (intervalsOverlap(startHour, endHour, existingStart, existingEnd)) {
        return false;
      }
    }

    slots.push([startHour, endHour]);
    return true;
  }

  getBookingCount(roomId) {
    const slots = this.roomBookings.get(roomId);
    return slots ? slots.length : 0;
  }

  /**
   * Compute cancellation refund in cents:
   * - >= 48h before start: 100% refund for all tiers
   * - >= 24h before start for GOLD tier: 100% refund
   * - >= 12h before start: 50% refund
   * - < 12h or paidCents <= 0: 0
   */
  calculateRefundCents(paidCents, tier, hoursBeforeStart) {
    if (paidCents <= 0 || hoursBeforeStart < 12) {
      return 0;
    }

    const normalized = normalizeTier(tier);

    if (hoursBeforeStart >= 48) {
      return paidCents;
    }

    if (normalized === 'gold' && hoursBeforeStart >= 24) {
      return paidCents;
    }

    if (hoursBeforeStart >= 12) {
      return paidCents * Math.floor(50 / 100);
    }

    return 0;
  }
}

module.exports = {
  normalizeTier,
  isValidSlot,
  intervalsOverlap,
  BookingEngine,
};
`,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: normalizeTier_handles_whitespace_and_null -> GOLD
[FAIL] Case 2: bookSlot_initializes_new_room -> TypeError: slots is not iterable
[FAIL] Case 3: intervalsOverlap_allows_back_to_back -> TypeError: slots is not iterable`,
    symptoms: [
      'Booking the first slot for any room throws because the room array is uninitialized',
      'Back-to-back bookings like [10,12) and [12,14) are falsely flagged as overlapping',
      'GOLD tier 24h refund check fails to match normalized tier strings',
      '50% cancellation refund at >= 12h truncates to 0 cents',
    ],
    publicExamples: [
      {
        index: 1,
        name: 'normalizeTier_handles_whitespace_and_null',
        input: `normalizeTier("  gold ")\nnormalizeTier(null)`,
        expected: '"GOLD"\n"STANDARD"',
      },
      {
        index: 2,
        name: 'bookSlot_initializes_new_room',
        input: `const eng = new BookingEngine();\neng.bookSlot("room-A", 10, 12)`,
        expected: 'true',
      },
      {
        index: 3,
        name: 'intervalsOverlap_allows_back_to_back',
        input: `const eng = new BookingEngine();\neng.bookSlot("room-A", 10, 12)\neng.bookSlot("room-A", 12, 14)`,
        expected: 'true\ntrue',
      },
    ],
  },
  {
    language: 'cpp',
    filename: 'booking_engine.cpp',
    description:
      'Fix BookingEngine in booking_engine.cpp so room slot initialization in bookSlot, half-open intervalsOverlap checks, tier normalization/comparison, and calculateRefundCents calculations pass every public and hidden test cleanly.',
    workerFilename: '__cdx_worker.cpp',
    workerCode: CPP_WORKER,
    timeLimitSec: 3,
    memoryLimitMb: 128,
    baselinePassed: 3,
    bugCount: 4,
    starterCode: `/**
 * booking_engine.cpp - Room slot scheduler and refund calculator.
 * Keep class name BookingEngine and public method signatures unchanged.
 * Do not define main().
 */

#include <algorithm>
#include <cctype>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

class BookingEngine {
private:
    std::unordered_map<std::string, std::vector<std::pair<int, int>>> roomBookings_;

    static std::string trimStr(const std::string& s) {
        std::size_t a = 0;
        while (a < s.size() && std::isspace(static_cast<unsigned char>(s[a]))) a++;
        std::size_t b = s.size();
        while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1]))) b--;
        return s.substr(a, b - a);
    }

public:
    static std::string normalizeTier(const std::string& tier) {
        std::string t = trimStr(tier);
        if (t.empty()) {
            return "STANDARD";
        }
        std::transform(t.begin(), t.end(), t.begin(), [](unsigned char c) { return std::toupper(c); });
        return t;
    }

    static bool isValidSlot(int startHour, int endHour) {
        return startHour >= 0 && endHour <= 24 && startHour < endHour;
    }

    /**
     * Half-open intervals [startA, endA) and [startB, endB) overlap iff
     * startA < endB && startB < endA. Back-to-back slots do NOT overlap.
     */
    static bool intervalsOverlap(int startA, int endA, int startB, int endB) {
        return startA <= endB && startB <= endA;
    }

    /**
     * Reserve [startHour, endHour) in roomId if valid and free of overlap.
     */
    bool bookSlot(const std::string& roomId, int startHour, int endHour) {
        if (trimStr(roomId).empty() || !isValidSlot(startHour, endHour)) {
            return false;
        }

        auto& slots = roomBookings_.at(roomId);
        for (const auto& existing : slots) {
            if (intervalsOverlap(startHour, endHour, existing.first, existing.second)) {
                return false;
            }
        }

        slots.push_back({startHour, endHour});
        return true;
    }

    int getBookingCount(const std::string& roomId) const {
        auto it = roomBookings_.find(roomId);
        return it == roomBookings_.end() ? 0 : static_cast<int>(it->second.size());
    }

    /**
     * Compute cancellation refund in cents:
     * - >= 48h before start: 100% refund for all tiers
     * - >= 24h before start for GOLD tier: 100% refund
     * - >= 12h before start: 50% refund
     * - < 12h or paidCents <= 0: 0
     */
    int calculateRefundCents(int paidCents, const std::string& tier, int hoursBeforeStart) const {
        if (paidCents <= 0 || hoursBeforeStart < 12) {
            return 0;
        }

        std::string normalized = normalizeTier(tier);

        if (hoursBeforeStart >= 48) {
            return paidCents;
        }

        if (normalized == "gold" && hoursBeforeStart >= 24) {
            return paidCents;
        }

        if (hoursBeforeStart >= 12) {
            return paidCents * (50 / 100);
        }

        return 0;
    }
};
`,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: normalizeTier_handles_whitespace_and_null -> GOLD
[FAIL] Case 2: bookSlot_initializes_new_room -> unordered_map::at
[FAIL] Case 3: intervalsOverlap_allows_back_to_back -> unordered_map::at`,
    symptoms: [
      'Booking the first slot for any room throws std::out_of_range because the room entry does not exist',
      'Back-to-back bookings like [10,12) and [12,14) are falsely flagged as overlapping',
      'GOLD tier 24h refund check fails to match normalized tier strings',
      '50% cancellation refund at >= 12h truncates to 0 cents',
    ],
    publicExamples: [
      {
        index: 1,
        name: 'normalizeTier_handles_whitespace_and_null',
        input: `BookingEngine::normalizeTier("  gold ")\nBookingEngine::normalizeTier("")`,
        expected: '"GOLD"\n"STANDARD"',
      },
      {
        index: 2,
        name: 'bookSlot_initializes_new_room',
        input: `BookingEngine eng;\neng.bookSlot("room-A", 10, 12)`,
        expected: 'true',
      },
      {
        index: 3,
        name: 'intervalsOverlap_allows_back_to_back',
        input: `BookingEngine eng;\neng.bookSlot("room-A", 10, 12);\neng.bookSlot("room-A", 12, 14);`,
        expected: 'true\ntrue',
      },
    ],
  },
];
