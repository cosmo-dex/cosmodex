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

import rate_limiter as _mod


def _send(payload):
    _proto.write(json.dumps(payload) + "\\n")
    _proto.flush()


def _make(cfg):
    return _mod.create_rate_limiter(cfg or {})


def _dispatch(action, inp):
    rl = _make(inp.get("config"))
    if action == "reset_sequence":
        first = rl["allow_request"](inp["user"], inp["t1"])
        reset_active = rl["reset_user"](inp["user"])
        reset_missing = rl["reset_user"](inp["missing"])
        after_reset = rl["allow_request"](inp["user"], inp["t2"])
        return {
            "first": first["allowed"],
            "resetActive": reset_active,
            "resetMissing": reset_missing,
            "afterReset": after_reset["allowed"],
        }
    if action == "isolate_users":
        a1 = rl["allow_request"](inp["u1"], inp["t1"])
        b1 = rl["allow_request"](inp["u2"], inp["t2"])
        return {"aAllowed": a1["allowed"], "bAllowed": b1["allowed"], "bRemaining": b1["remaining"]}
    if action == "get_remaining_after":
        for t in inp["allowAt"]:
            rl["allow_request"](inp["user"], t)
        return rl["get_remaining"](inp["user"], inp["queryAt"])
    if action == "allow_after":
        for t in inp["allowAt"]:
            rl["allow_request"](inp["user"], t)
        r = rl["allow_request"](inp["user"], inp["checkAt"])
        return {"allowed": r["allowed"], "remaining": r["remaining"], "retryAfterMs": r["retry_after_ms"]}
    if action == "invalid_users":
        return {
            "emptyAllowed": rl["allow_request"]("", inp["t"])["allowed"],
            "nullAllowed": rl["allow_request"](None, inp["t"])["allowed"],
        }
    if action == "burst_refill":
        r1 = rl["allow_request"](inp["user"], inp["t1"])
        r2 = rl["allow_request"](inp["user"], inp["t2"])
        r3 = rl["allow_request"](inp["user"], inp["t3"])
        rem = rl["get_remaining"](inp["user"], inp["t4"])
        r4 = rl["allow_request"](inp["user"], inp["t4"])
        return {
            "r1": r1["allowed"],
            "r2": r2["allowed"],
            "r3": r3["allowed"],
            "rem": rem,
            "r4Allowed": r4["allowed"],
            "r4Remaining": r4["remaining"],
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

const JAVA_WORKER = `import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.*;

class DebugWorker {
  private static String esc(String s) {
    if (s == null) return "";
    return s.replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"").replace("\\n", "\\\\n").replace("\\t", "    ").replace("\\r", "");
  }

  private static String extractString(String json, String key, String fallback) {
    Pattern p = Pattern.compile("\\"" + Pattern.quote(key) + "\\"\\\\s*:\\\\s*\\"((?:\\\\\\\\.|[^\\\\\\"\\\\\\\\])*)\\"");
    Matcher m = p.matcher(json);
    if (!m.find()) return fallback;
    return m.group(1).replace("\\\\\\"", "\\"").replace("\\\\\\\\", "\\\\");
  }

  private static long extractLong(String json, String key, long fallback) {
    Pattern p = Pattern.compile("\\"" + Pattern.quote(key) + "\\"\\\\s*:\\\\s*(-?\\\\d+)");
    Matcher m = p.matcher(json);
    return m.find() ? Long.parseLong(m.group(1)) : fallback;
  }

  private static long[] extractLongArray(String json, String key) {
    int k = json.indexOf("\\"" + key + "\\"");
    if (k < 0) return new long[0];
    int a1 = json.indexOf('[', k);
    int a2 = json.indexOf(']', a1);
    if (a1 < 0 || a2 < 0 || a2 <= a1 + 1) return new long[0];
    String[] parts = json.substring(a1 + 1, a2).split(",");
    List<Long> nums = new ArrayList<>();
    for (String part : parts) {
      String t = part.trim();
      if (!t.isEmpty()) nums.add(Long.parseLong(t));
    }
    long[] out = new long[nums.size()];
    for (int i = 0; i < nums.size(); i++) out[i] = nums.get(i);
    return out;
  }

  private static String dispatch(String action, String line) {
    int maxReq = (int) extractLong(line, "maxRequests", 5);
    long windowMs = extractLong(line, "windowMs", 1000);
    RateLimiter rl = new RateLimiter(maxReq, windowMs);
    switch (action) {
      case "reset_sequence": {
        String u = extractString(line, "user", "u1");
        String miss = extractString(line, "missing", "missing");
        RateLimiter.Result first = rl.allowRequest(u, extractLong(line, "t1", 100));
        boolean resetActive = rl.resetUser(u);
        boolean resetMissing = rl.resetUser(miss);
        RateLimiter.Result after = rl.allowRequest(u, extractLong(line, "t2", 200));
        return "{\\"first\\":" + first.allowed + ",\\"resetActive\\":" + resetActive
          + ",\\"resetMissing\\":" + resetMissing + ",\\"afterReset\\":" + after.allowed + "}";
      }
      case "isolate_users": {
        RateLimiter.Result a1 = rl.allowRequest(extractString(line, "u1", "alice"), extractLong(line, "t1", 100));
        RateLimiter.Result b1 = rl.allowRequest(extractString(line, "u2", "bob"), extractLong(line, "t2", 150));
        return "{\\"aAllowed\\":" + a1.allowed + ",\\"bAllowed\\":" + b1.allowed + ",\\"bRemaining\\":" + b1.remaining + "}";
      }
      case "get_remaining_after": {
        String u = extractString(line, "user", "u1");
        for (long t : extractLongArray(line, "allowAt")) rl.allowRequest(u, t);
        return String.valueOf(rl.getRemaining(u, extractLong(line, "queryAt", 0)));
      }
      case "allow_after": {
        String u = extractString(line, "user", "u1");
        for (long t : extractLongArray(line, "allowAt")) rl.allowRequest(u, t);
        RateLimiter.Result r = rl.allowRequest(u, extractLong(line, "checkAt", 0));
        return "{\\"allowed\\":" + r.allowed + ",\\"remaining\\":" + r.remaining + ",\\"retryAfterMs\\":" + r.retryAfterMs + "}";
      }
      case "invalid_users": {
        long t = extractLong(line, "t", 100);
        return "{\\"emptyAllowed\\":" + rl.allowRequest("", t).allowed
          + ",\\"nullAllowed\\":" + rl.allowRequest(null, t).allowed + "}";
      }
      case "burst_refill": {
        String u = extractString(line, "user", "u1");
        boolean r1 = rl.allowRequest(u, extractLong(line, "t1", 100)).allowed;
        boolean r2 = rl.allowRequest(u, extractLong(line, "t2", 200)).allowed;
        boolean r3 = rl.allowRequest(u, extractLong(line, "t3", 300)).allowed;
        int rem = rl.getRemaining(u, extractLong(line, "t4", 650));
        RateLimiter.Result r4 = rl.allowRequest(u, extractLong(line, "t4", 650));
        return "{\\"r1\\":" + r1 + ",\\"r2\\":" + r2 + ",\\"r3\\":" + r3
          + ",\\"rem\\":" + rem + ",\\"r4Allowed\\":" + r4.allowed + ",\\"r4Remaining\\":" + r4.remaining + "}";
      }
      default:
        throw new RuntimeException("Unknown action: " + action);
    }
  }

  public static void main(String[] args) throws Exception {
    BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    FileDescriptor fd3 = new FileDescriptor();
    java.lang.reflect.Field fdField = FileDescriptor.class.getDeclaredField("fd");
    fdField.setAccessible(true);
    fdField.setInt(fd3, 3);
    BufferedWriter proto = new BufferedWriter(new OutputStreamWriter(new FileOutputStream(fd3), StandardCharsets.UTF_8));
    String line;
    while ((line = in.readLine()) != null) {
      line = line.trim();
      if (line.isEmpty()) continue;
      String reqId = extractString(line, "id", "");
      String action = extractString(line, "action", "");
      try {
        proto.write("{\\"id\\":\\"" + esc(reqId) + "\\",\\"ok\\":true,\\"value\\":" + dispatch(action, line) + "}\\n");
      } catch (Throwable t) {
        StringWriter sw = new StringWriter();
        t.printStackTrace(new PrintWriter(sw));
        String[] lines = sw.toString().split("\\n");
        StringBuilder sb = new StringBuilder();
        int kept = 0;
        for (int i = 0; i < lines.length && kept < 6; i++) {
          String ln = lines[i].replace("\\r", "");
          if (i > 0 && ln.contains("DebugWorker")) continue;
          if (kept > 0) sb.append("\\n");
          sb.append(i == 0 ? ln.trim() : ln);
          kept++;
        }
        proto.write("{\\"id\\":\\"" + esc(reqId) + "\\",\\"ok\\":false,\\"error\\":\\"" + esc(sb.toString()) + "\\"}\\n");
      }
      proto.flush();
    }
  }
}
`;

const CPP_WORKER = `#include "rate_limiter.cpp"

#include <iostream>
#include <sstream>
#include <string>
#include <unistd.h>
#include <vector>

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

  static long long getInt(const std::string& j, const std::string& key, long long fallback = 0) {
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
    return std::stoll(j.substr(p, end - p));
  }

  static std::vector<long long> getIntArray(const std::string& j, const std::string& key) {
    std::vector<long long> out;
    auto p = j.find("\\"" + key + "\\"");
    if (p == std::string::npos) return out;
    auto a1 = j.find('[', p);
    auto a2 = j.find(']', a1 == std::string::npos ? 0 : a1);
    if (a1 == std::string::npos || a2 == std::string::npos || a2 <= a1 + 1) return out;
    std::stringstream ss(j.substr(a1 + 1, a2 - a1 - 1));
    std::string item;
    while (std::getline(ss, item, ',')) {
      std::size_t i = 0;
      while (i < item.size() && (item[i] == ' ' || item[i] == '\\t')) ++i;
      if (i < item.size()) out.push_back(std::stoll(item.substr(i)));
    }
    return out;
  }

  static std::string b(bool v) { return v ? "true" : "false"; }

  static std::string dispatch(const std::string& action, const std::string& line) {
    int maxReq = static_cast<int>(getInt(line, "maxRequests", 5));
    long long windowMs = getInt(line, "windowMs", 1000);
    RateLimiter rl(maxReq, windowMs);
    if (action == "reset_sequence") {
      std::string u = getString(line, "user", "u1");
      std::string miss = getString(line, "missing", "missing");
      auto first = rl.allowRequest(u, getInt(line, "t1", 100));
      bool ra = rl.resetUser(u);
      bool rm = rl.resetUser(miss);
      auto after = rl.allowRequest(u, getInt(line, "t2", 200));
      return "{\\"first\\":" + b(first.allowed) + ",\\"resetActive\\":" + b(ra) + ",\\"resetMissing\\":" + b(rm) + ",\\"afterReset\\":" + b(after.allowed) + "}";
    }
    if (action == "isolate_users") {
      auto a1 = rl.allowRequest(getString(line, "u1", "alice"), getInt(line, "t1", 100));
      auto b1 = rl.allowRequest(getString(line, "u2", "bob"), getInt(line, "t2", 150));
      return "{\\"aAllowed\\":" + b(a1.allowed) + ",\\"bAllowed\\":" + b(b1.allowed) + ",\\"bRemaining\\":" + std::to_string(b1.remaining) + "}";
    }
    if (action == "get_remaining_after") {
      std::string u = getString(line, "user", "u1");
      for (long long t : getIntArray(line, "allowAt")) rl.allowRequest(u, t);
      return std::to_string(rl.getRemaining(u, getInt(line, "queryAt", 0)));
    }
    if (action == "allow_after") {
      std::string u = getString(line, "user", "u1");
      for (long long t : getIntArray(line, "allowAt")) rl.allowRequest(u, t);
      auto r = rl.allowRequest(u, getInt(line, "checkAt", 0));
      return "{\\"allowed\\":" + b(r.allowed) + ",\\"remaining\\":" + std::to_string(r.remaining) + ",\\"retryAfterMs\\":" + std::to_string(r.retryAfterMs) + "}";
    }
    if (action == "invalid_users") {
      long long t = getInt(line, "t", 100);
      return "{\\"emptyAllowed\\":" + b(rl.allowRequest("", t).allowed) + ",\\"nullAllowed\\":" + b(rl.allowRequest("   ", t).allowed) + "}";
    }
    if (action == "burst_refill") {
      std::string u = getString(line, "user", "u1");
      bool r1 = rl.allowRequest(u, getInt(line, "t1", 100)).allowed;
      bool r2 = rl.allowRequest(u, getInt(line, "t2", 200)).allowed;
      bool r3 = rl.allowRequest(u, getInt(line, "t3", 300)).allowed;
      int rem = rl.getRemaining(u, getInt(line, "t4", 650));
      auto r4 = rl.allowRequest(u, getInt(line, "t4", 650));
      return "{\\"r1\\":" + b(r1) + ",\\"r2\\":" + b(r2) + ",\\"r3\\":" + b(r3)
        + ",\\"rem\\":" + std::to_string(rem) + ",\\"r4Allowed\\":" + b(r4.allowed) + ",\\"r4Remaining\\":" + std::to_string(r4.remaining) + "}";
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

export const RATE_LIMITER_EXTRA_VARIANTS: DebugVariantSeed[] = [
  {
    language: 'python',
    filename: 'rate_limiter.py',
    description:
      'Debug rate_limiter.py so create_rate_limiter isolates per-user buckets, evicts exact boundary timestamps, computes valid retry_after_ms values without stale references, prunes expired entries in get_remaining, and handles invalid users or zero maxRequests limits cleanly.',
    workerFilename: '__cdx_worker.py',
    workerCode: PY_WORKER,
    timeLimitSec: 4,
    memoryLimitMb: 128,
    baselinePassed: 2,
    bugCount: 4,
    starterCode: `"""
rate_limiter.py - In-memory sliding-window rate limiter.
Fix all seeded defects while keeping create_rate_limiter(config).
"""

import time
from typing import Dict, List, Any, Optional


def create_rate_limiter(config: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """
    Create a sliding-window rate limiter tracking per-user timestamps.
    Config keys: maxRequests (default 5), windowMs (default 1000).
    """
    cfg = config or {}
    max_requests = int(cfg["maxRequests"]) if "maxRequests" in cfg and cfg["maxRequests"] is not None else 5
    raw_window = cfg.get("windowMs", 1000)
    window_ms = int(raw_window) if raw_window and int(raw_window) > 0 else 1000

    buckets: Dict[str, List[int]] = {}
    shared_default_bucket: List[int] = []

    def prune_in_place(timestamps: List[int], now_ms: int) -> List[int]:
        """Keep only timestamps strictly inside (now_ms - window_ms, now_ms]."""
        window_start = now_ms - window_ms
        kept = [ts for ts in timestamps if ts >= window_start]
        timestamps[:] = kept
        return timestamps

    def is_valid_user(user_id: Any) -> bool:
        return isinstance(user_id, str) and len(user_id.strip()) > 0

    def allow_request(user_id: Any, now_ms: Optional[int] = None) -> Dict[str, Any]:
        """
        Check whether user_id may proceed at now_ms.
        Returns { allowed, remaining, retry_after_ms }.
        """
        if not is_valid_user(user_id):
            return {"allowed": False, "remaining": 0, "retry_after_ms": 0}

        now = int(now_ms) if now_ms is not None else int(time.time() * 1000)
        existing = buckets.get(user_id, shared_default_bucket)
        active = prune_in_place(existing, now)

        if len(active) >= max_requests:
            buckets[user_id] = active
            ref_ts = active[-1] if active else 0
            retry_after_ms = max(0, ref_ts + window_ms - now)
            return {"allowed": False, "remaining": 0, "retry_after_ms": retry_after_ms}

        active.append(now)
        buckets[user_id] = active
        return {
            "allowed": True,
            "remaining": max(0, max_requests - len(active)),
            "retry_after_ms": 0,
        }

    def get_remaining(user_id: Any, now_ms: Optional[int] = None) -> int:
        """Return remaining allowed requests at now_ms after pruning expired entries."""
        if not is_valid_user(user_id) or max_requests <= 0:
            return 0
        bucket = buckets.get(user_id)
        if bucket is None:
            return max_requests
        return max(0, max_requests - len(bucket))

    def reset_user(user_id: Any) -> bool:
        """Remove tracked timestamps for user_id; return True if user existed."""
        if not is_valid_user(user_id):
            return False
        if user_id in buckets:
            del buckets[user_id]
            return True
        return False

    return {
        "allow_request": allow_request,
        "get_remaining": get_remaining,
        "reset_user": reset_user,
    }
`,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: resetUser_clears_bucket
[FAIL] Case 2: allowRequest_isolates_users -> Expected bAllowed=true, got bAllowed=false
[FAIL] Case 3: getRemaining_prunes_expired -> Expected 2, got 0`,
    symptoms: [
      'Requests from one user leak into another user bucket when buckets initialize',
      'get_remaining reports stale quota after timestamps have expired',
      'Boundary requests at exact now == ts + window_ms are not evicted',
      'retry_after_ms uses the newest timestamp instead of the oldest (and must return 0 when maxRequests <= 0)',
    ],
    publicExamples: [
      {
        index: 1,
        name: 'resetUser_clears_bucket',
        input: `rl = create_rate_limiter({"maxRequests": 2, "windowMs": 1000})\nrl["allow_request"]("u1", 100)\nrl["reset_user"]("u1")\nrl["reset_user"]("missing")\nrl["allow_request"]("u1", 200)`,
        expected: 'allowed: true\ntrue\nfalse\nallowed: true',
      },
      {
        index: 2,
        name: 'allowRequest_isolates_users',
        input: `rl = create_rate_limiter({"maxRequests": 1, "windowMs": 1000})\nrl["allow_request"]("alice", 100)\nrl["allow_request"]("bob", 150)`,
        expected: 'alice -> allowed: true\nbob -> allowed: true, remaining: 0',
      },
      {
        index: 3,
        name: 'getRemaining_prunes_expired',
        input: `rl = create_rate_limiter({"maxRequests": 2, "windowMs": 1000})\nrl["allow_request"]("u1", 100)\nrl["allow_request"]("u1", 200)\nrl["get_remaining"]("u1", 1500)`,
        expected: '2',
      },
    ],
  },
  {
    language: 'java',
    filename: 'RateLimiter.java',
    description:
      'Debug RateLimiter.java so sliding-window throttling isolates per-user buckets, evicts exact boundary timestamps, computes valid retryAfterMs values from the oldest active request, prunes expired entries in getRemaining, and handles invalid users or non-positive maxRequests limits cleanly.',
    workerFilename: 'DebugWorker.java',
    workerCode: JAVA_WORKER,
    timeLimitSec: 5,
    memoryLimitMb: 256,
    baselinePassed: 2,
    bugCount: 4,
    starterCode: `import java.util.*;

/**
 * RateLimiter.java - In-memory sliding-window rate limiter.
 * Keep class/inner class names and public method signatures unchanged.
 * Do not add a main() method inside RateLimiter.
 */
public class RateLimiter {

    public static class Result {
        public final boolean allowed;
        public final int remaining;
        public final long retryAfterMs;

        public Result(boolean allowed, int remaining, long retryAfterMs) {
            this.allowed = allowed;
            this.remaining = remaining;
            this.retryAfterMs = retryAfterMs;
        }
    }

    private final int maxRequests;
    private final long windowMs;
    private final Map<String, List<Long>> buckets = new HashMap<>();
    private final List<Long> sharedDefaultBucket = new ArrayList<>();

    public RateLimiter(int maxRequests, long windowMs) {
        this.maxRequests = maxRequests;
        this.windowMs = windowMs > 0 ? windowMs : 1000;
    }

    private void pruneInPlace(List<Long> timestamps, long nowMs) {
        long windowStart = nowMs - windowMs;
        timestamps.removeIf(ts -> ts < windowStart);
    }

    private boolean isValidUser(String userId) {
        return userId != null && !userId.trim().isEmpty();
    }

    /**
     * Allow or reject a request for userId at nowMs.
     * Window is half-open: timestamps <= nowMs - windowMs are expired.
     */
    public Result allowRequest(String userId, long nowMs) {
        if (!isValidUser(userId)) {
            return new Result(false, 0, 0);
        }

        List<Long> active = buckets.getOrDefault(userId, sharedDefaultBucket);
        pruneInPlace(active, nowMs);

        if (active.size() >= maxRequests) {
            buckets.put(userId, active);
            long refTs = active.isEmpty() ? 0 : active.get(active.size() - 1);
            long retryAfter = Math.max(0, refTs + windowMs - nowMs);
            return new Result(false, 0, retryAfter);
        }

        active.add(nowMs);
        buckets.put(userId, active);
        return new Result(true, Math.max(0, maxRequests - active.size()), 0);
    }

    /**
     * Return remaining quota for userId at nowMs after pruning expired timestamps.
     */
    public int getRemaining(String userId, long nowMs) {
        if (!isValidUser(userId) || maxRequests <= 0) {
            return 0;
        }
        List<Long> bucket = buckets.get(userId);
        if (bucket == null) {
            return maxRequests;
        }
        return Math.max(0, maxRequests - bucket.size());
    }

    /**
     * Delete tracked history for userId; return true if user existed.
     */
    public boolean resetUser(String userId) {
        if (!isValidUser(userId)) {
            return false;
        }
        return buckets.remove(userId) != null;
    }
}
`,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: resetUser_clears_bucket
[FAIL] Case 2: allowRequest_isolates_users -> Expected bAllowed=true, got bAllowed=false
[FAIL] Case 3: getRemaining_prunes_expired -> Expected 2, got 0`,
    symptoms: [
      'Requests from one user leak into another user bucket when buckets initialize',
      'getRemaining reports stale quota after timestamps have expired',
      'Boundary requests at exact now == ts + windowMs are not evicted',
      'retryAfterMs uses the newest timestamp instead of the oldest (and must return 0 when maxRequests <= 0)',
    ],
    publicExamples: [
      {
        index: 1,
        name: 'resetUser_clears_bucket',
        input: `RateLimiter rl = new RateLimiter(2, 1000);\nrl.allowRequest("u1", 100)\nrl.resetUser("u1")\nrl.resetUser("missing")\nrl.allowRequest("u1", 200)`,
        expected: 'allowed: true\ntrue\nfalse\nallowed: true',
      },
      {
        index: 2,
        name: 'allowRequest_isolates_users',
        input: `RateLimiter rl = new RateLimiter(1, 1000);\nrl.allowRequest("alice", 100)\nrl.allowRequest("bob", 150)`,
        expected: 'alice -> allowed: true\nbob -> allowed: true, remaining: 0',
      },
      {
        index: 3,
        name: 'getRemaining_prunes_expired',
        input: `RateLimiter rl = new RateLimiter(2, 1000);\nrl.allowRequest("u1", 100)\nrl.allowRequest("u1", 200)\nrl.getRemaining("u1", 1500)`,
        expected: '2',
      },
    ],
  },
  {
    language: 'cpp',
    filename: 'rate_limiter.cpp',
    description:
      'Debug rate_limiter.cpp so RateLimiter isolates per-user buckets, evicts exact boundary timestamps, computes valid retryAfterMs values from the oldest active request, prunes expired entries in getRemaining, and handles blank users or non-positive maxRequests limits cleanly.',
    workerFilename: '__cdx_worker.cpp',
    workerCode: CPP_WORKER,
    timeLimitSec: 3,
    memoryLimitMb: 128,
    baselinePassed: 2,
    bugCount: 4,
    starterCode: `/**
 * rate_limiter.cpp - In-memory sliding-window rate limiter.
 * Keep struct/class names and public method signatures unchanged.
 * Do not define main().
 */

#include <algorithm>
#include <cctype>
#include <string>
#include <unordered_map>
#include <vector>

struct LimitResult {
    bool allowed;
    int remaining;
    long long retryAfterMs;
};

class RateLimiter {
private:
    int maxRequests_;
    long long windowMs_;
    std::unordered_map<std::string, std::vector<long long>> buckets_;
    std::vector<long long> sharedDefaultBucket_;

    void pruneInPlace(std::vector<long long>& timestamps, long long nowMs) {
        long long windowStart = nowMs - windowMs_;
        std::size_t w = 0;
        for (std::size_t i = 0; i < timestamps.size(); ++i) {
            if (timestamps[i] >= windowStart) {
                timestamps[w++] = timestamps[i];
            }
        }
        timestamps.resize(w);
    }

    static bool isValidUser(const std::string& userId) {
        for (unsigned char c : userId) {
            if (!std::isspace(c)) return true;
        }
        return false;
    }

public:
    RateLimiter(int maxRequests, long long windowMs)
        : maxRequests_(maxRequests), windowMs_(windowMs > 0 ? windowMs : 1000) {}

    /**
     * Allow or reject a request for userId at nowMs.
     * Window is half-open: timestamps <= nowMs - windowMs are expired.
     */
    LimitResult allowRequest(const std::string& userId, long long nowMs) {
        if (!isValidUser(userId)) {
            return {false, 0, 0};
        }

        auto it = buckets_.find(userId);
        std::vector<long long>& active = (it != buckets_.end()) ? it->second : sharedDefaultBucket_;
        pruneInPlace(active, nowMs);

        if (static_cast<int>(active.size()) >= maxRequests_) {
            buckets_[userId] = active;
            long long refTs = active.empty() ? 0 : active.back();
            long long retryAfter = std::max(0LL, refTs + windowMs_ - nowMs);
            return {false, 0, retryAfter};
        }

        active.push_back(nowMs);
        buckets_[userId] = active;
        return {true, std::max(0, maxRequests_ - static_cast<int>(active.size())), 0};
    }

    /**
     * Return remaining quota for userId at nowMs after pruning expired timestamps.
     */
    int getRemaining(const std::string& userId, long long nowMs) {
        if (!isValidUser(userId) || maxRequests_ <= 0) {
            return 0;
        }
        auto it = buckets_.find(userId);
        if (it == buckets_.end()) {
            return maxRequests_;
        }
        return std::max(0, maxRequests_ - static_cast<int>(it->second.size()));
    }

    /**
     * Delete tracked history for userId; return true if user existed.
     */
    bool resetUser(const std::string& userId) {
        if (!isValidUser(userId)) {
            return false;
        }
        return buckets_.erase(userId) > 0;
    }
};
`,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: resetUser_clears_bucket
[FAIL] Case 2: allowRequest_isolates_users -> Expected bAllowed=true, got bAllowed=false
[FAIL] Case 3: getRemaining_prunes_expired -> Expected 2, got 0`,
    symptoms: [
      'Requests from one user leak into another user bucket when buckets initialize',
      'getRemaining reports stale quota after timestamps have expired',
      'Boundary requests at exact now == ts + windowMs are not evicted',
      'retryAfterMs uses the newest timestamp instead of the oldest (and must return 0 when maxRequests <= 0)',
    ],
    publicExamples: [
      {
        index: 1,
        name: 'resetUser_clears_bucket',
        input: `RateLimiter rl(2, 1000);\nrl.allowRequest("u1", 100);\nrl.resetUser("u1");\nrl.resetUser("missing");\nrl.allowRequest("u1", 200);`,
        expected: 'allowed: true\ntrue\nfalse\nallowed: true',
      },
      {
        index: 2,
        name: 'allowRequest_isolates_users',
        input: `RateLimiter rl(1, 1000);\nrl.allowRequest("alice", 100);\nrl.allowRequest("bob", 150);`,
        expected: 'alice -> allowed: true\nbob -> allowed: true, remaining: 0',
      },
      {
        index: 3,
        name: 'getRemaining_prunes_expired',
        input: `RateLimiter rl(2, 1000);\nrl.allowRequest("u1", 100);\nrl.allowRequest("u1", 200);\nrl.getRemaining("u1", 1500);`,
        expected: '2',
      },
    ],
  },
];
