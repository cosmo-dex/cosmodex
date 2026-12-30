import type { DebugJudgeCase, DebugProblemSeed, DebugVariantSeed, PublicExampleSeed } from './types';
import { ORDER_PROCESSOR_EXTRA_VARIANTS } from './order-processor';
import { RATE_LIMITER_EXTRA_VARIANTS } from './rate-limiter';
import { BOOKING_ENGINE_EXTRA_VARIANTS } from './booking-engine';
import { LOG_AGGREGATOR_EXTRA_VARIANTS } from './log-aggregator';

interface LegacyJudgeConfig {
  workerFilename: string;
  workerTemplate: string;
  cases: DebugJudgeCase[];
}

interface LegacyProblemConfig {
  filename: string;
  errorLog: string;
  symptoms: string[];
  baselinePassed: number;
  bugCount: number;
  judge: LegacyJudgeConfig;
}

interface LegacyTestCaseSeed {
  input: string;
  expected: string;
  isPublic: boolean;
}

interface LegacyProblemSeed {
  taskId: string;
  title: string;
  description: string;
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  language: 'python' | 'javascript' | 'java' | 'cpp';
  basePoints: number;
  timeLimitSec: number;
  memoryLimitMb: number;
  tags: string[];
  buggyCode: string;
  debugConfig: LegacyProblemConfig;
  testCases: LegacyTestCaseSeed[];
}

const EXTRA_VARIANTS_BY_TASK: Record<string, DebugVariantSeed[]> = {
  'debug-py-order-processor-01': ORDER_PROCESSOR_EXTRA_VARIANTS,
  'debug-js-rate-limiter-01': RATE_LIMITER_EXTRA_VARIANTS,
  'debug-java-booking-engine-01': BOOKING_ENGINE_EXTRA_VARIANTS,
  'debug-cpp-log-aggregator-01': LOG_AGGREGATOR_EXTRA_VARIANTS,
};

function buildPythonWorker(): string {
  return `import io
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

import order_processor as _mod


def _send(payload):
    _proto.write(json.dumps(payload) + "\\n")
    _proto.flush()


def _dispatch(action, inp):
    if action == "compute_subtotal":
        return _mod.compute_subtotal(inp["items"])
    if action == "normalize_cart_summary":
        got = _mod.normalize_cart(inp["items"])
        by_sku = {x["sku"]: int(x["qty"]) for x in got}
        return {"count": len(by_sku), "bySku": by_sku}
    if action == "apply_coupon_pair":
        return {
            "first": _mod.apply_coupon(inp["subtotal"], inp["code1"], inp["coupons"]),
            "second": _mod.apply_coupon(inp["subtotal"], inp["code2"], inp["coupons"]),
        }
    if action == "apply_coupon":
        return _mod.apply_coupon(inp["subtotal"], inp["code"], inp["coupons"])
    if action == "calculate_tax":
        return _mod.calculate_tax(inp["amount"], inp["bps"])
    if action == "build_checkout_summary":
        s = _mod.build_checkout_summary(inp["items"], inp["code"], inp["coupons"], inp["bps"])
        return {
            "item_count": s["item_count"],
            "subtotal": s["subtotal"],
            "discounted": s["discounted"],
            "tax": s["tax"],
            "total": s["total"],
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
            value = _dispatch(req["action"], req.get("input") or {})
            _send({"id": req_id, "ok": True, "value": value})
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
}

const PYTHON_COUPONS = {
  SAVE10: { type: 'PERCENT', value: 10 },
  VIP25: { type: 'PERCENT', value: 25 },
  FLAT15: { type: 'FLAT', value: 15.0 },
};

const PYTHON_JUDGE_CASES: DebugJudgeCase[] = [
  {
    index: 1,
    name: 'compute_subtotal_basic',
    isPublic: true,
    action: 'compute_subtotal',
    input: { items: [{ sku: 'A1', price: 12.5, qty: 2 }, { sku: 'B2', price: 5.0, qty: 3 }] },
    expected: 40.0,
    tolerance: 0.01,
  },
  {
    index: 2,
    name: 'normalize_cart_merges_duplicates',
    isPublic: true,
    action: 'normalize_cart_summary',
    input: {
      items: [
        { sku: 'A1', price: 10.0, qty: 2 },
        { sku: 'B2', price: 5.0, qty: 1 },
        { sku: 'A1', price: 10.0, qty: 3 },
      ],
    },
    expected: { count: 2, bySku: { A1: 5, B2: 1 } },
  },
  {
    index: 3,
    name: 'apply_coupon_case_and_unknown',
    isPublic: true,
    action: 'apply_coupon_pair',
    input: { subtotal: 100.0, code1: ' save10 ', code2: 'NOPE', coupons: PYTHON_COUPONS },
    expected: { first: 90.0, second: 100.0 },
    tolerance: 0.01,
  },
  {
    index: 4,
    name: 'apply_coupon_flat_clamps_to_zero',
    isPublic: false,
    action: 'apply_coupon',
    input: { subtotal: 10.0, code: 'FLAT15', coupons: PYTHON_COUPONS },
    expected: 0.0,
    tolerance: 0.01,
  },
  {
    index: 5,
    name: 'calculate_tax_basis_points',
    isPublic: false,
    action: 'calculate_tax',
    input: { amount: 100.0, bps: 825 },
    expected: 8.25,
    tolerance: 0.01,
  },
  {
    index: 6,
    name: 'build_checkout_summary_full',
    isPublic: false,
    action: 'build_checkout_summary',
    input: {
      items: [
        { sku: 'A1', price: 20.0, qty: 2 },
        { sku: 'A1', price: 20.0, qty: 1 },
        { sku: 'C3', price: 10.0, qty: 2 },
      ],
      code: 'SAVE10',
      coupons: PYTHON_COUPONS,
      bps: 1000,
    },
    expected: { item_count: 5, subtotal: 80.0, discounted: 72.0, tax: 7.2, total: 79.2 },
    tolerance: 0.01,
  },
  {
    index: 7,
    name: 'empty_cart_checkout',
    isPublic: false,
    action: 'build_checkout_summary',
    input: { items: [], code: 'FLAT15', coupons: PYTHON_COUPONS, bps: 825 },
    expected: { item_count: 0, subtotal: 0.0, discounted: 0.0, tax: 0.0, total: 0.0 },
    tolerance: 0.01,
  },
  {
    index: 8,
    name: 'ignore_non_positive_qty',
    isPublic: false,
    action: 'build_checkout_summary',
    input: {
      items: [
        { sku: 'A1', price: 10.0, qty: 0 },
        { sku: 'B2', price: 15.0, qty: -2 },
        { sku: 'C3', price: 25.0, qty: 2 },
      ],
      code: '',
      coupons: PYTHON_COUPONS,
      bps: 500,
    },
    expected: { item_count: 2, subtotal: 50.0, discounted: 50.0, tax: 2.5, total: 52.5 },
    tolerance: 0.01,
  },
];

function buildJsWorker(): string {
  return `const fs = require('node:fs');
const readline = require('node:readline');
const _writeSync = fs.writeSync.bind(fs);
const _jsonStringify = JSON.stringify.bind(JSON);
const _mod = require('./rate_limiter.js');
const _factory = typeof _mod === 'function'
  ? _mod
  : (_mod && (_mod.createRateLimiter || _mod.default));

function send(obj) {
  _writeSync(3, _jsonStringify(obj) + '\\n');
}

function dispatch(action, inp) {
  const rl = _factory(inp.config || {});
  if (action === 'reset_sequence') {
    const first = rl.allowRequest(inp.user, inp.t1);
    const resetActive = rl.resetUser(inp.user);
    const resetMissing = rl.resetUser(inp.missing);
    const afterReset = rl.allowRequest(inp.user, inp.t2);
    return { first: first.allowed, resetActive, resetMissing, afterReset: afterReset.allowed };
  }
  if (action === 'isolate_users') {
    const a1 = rl.allowRequest(inp.u1, inp.t1);
    const b1 = rl.allowRequest(inp.u2, inp.t2);
    return { aAllowed: a1.allowed, bAllowed: b1.allowed, bRemaining: b1.remaining };
  }
  if (action === 'get_remaining_after') {
    for (const t of inp.allowAt) rl.allowRequest(inp.user, t);
    return rl.getRemaining(inp.user, inp.queryAt);
  }
  if (action === 'allow_after') {
    for (const t of inp.allowAt) rl.allowRequest(inp.user, t);
    const r = rl.allowRequest(inp.user, inp.checkAt);
    return { allowed: r.allowed, remaining: r.remaining, retryAfterMs: r.retryAfterMs };
  }
  if (action === 'invalid_users') {
    return {
      emptyAllowed: rl.allowRequest('', inp.t).allowed,
      nullAllowed: rl.allowRequest(null, inp.t).allowed,
    };
  }
  if (action === 'burst_refill') {
    const r1 = rl.allowRequest(inp.user, inp.t1);
    const r2 = rl.allowRequest(inp.user, inp.t2);
    const r3 = rl.allowRequest(inp.user, inp.t3);
    const rem = rl.getRemaining(inp.user, inp.t4);
    const r4 = rl.allowRequest(inp.user, inp.t4);
    return {
      r1: r1.allowed,
      r2: r2.allowed,
      r3: r3.allowed,
      rem,
      r4Allowed: r4.allowed,
      r4Remaining: r4.remaining,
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
    const value = dispatch(req.action, req.input || {});
    send({ id: reqId, ok: true, value });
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
}

const JS_JUDGE_CASES: DebugJudgeCase[] = [
  {
    index: 1,
    name: 'resetUser_clears_bucket',
    isPublic: true,
    action: 'reset_sequence',
    input: { config: { maxRequests: 2, windowMs: 1000 }, user: 'u1', missing: 'missing', t1: 100, t2: 200 },
    expected: { first: true, resetActive: true, resetMissing: false, afterReset: true },
  },
  {
    index: 2,
    name: 'allowRequest_isolates_users',
    isPublic: true,
    action: 'isolate_users',
    input: { config: { maxRequests: 1, windowMs: 1000 }, u1: 'alice', u2: 'bob', t1: 100, t2: 150 },
    expected: { aAllowed: true, bAllowed: true, bRemaining: 0 },
  },
  {
    index: 3,
    name: 'getRemaining_prunes_expired',
    isPublic: true,
    action: 'get_remaining_after',
    input: { config: { maxRequests: 2, windowMs: 1000 }, user: 'u1', allowAt: [100, 200], queryAt: 1500 },
    expected: 2,
  },
  {
    index: 4,
    name: 'sliding_window_exact_boundary',
    isPublic: false,
    action: 'allow_after',
    input: { config: { maxRequests: 2, windowMs: 1000 }, user: 'u1', allowAt: [100, 500], checkAt: 1100 },
    expected: { allowed: true, remaining: 0, retryAfterMs: 0 },
  },
  {
    index: 5,
    name: 'retryAfterMs_uses_oldest_timestamp',
    isPublic: false,
    action: 'allow_after',
    input: { config: { maxRequests: 2, windowMs: 1000 }, user: 'u1', allowAt: [100, 400], checkAt: 500 },
    expected: { allowed: false, remaining: 0, retryAfterMs: 600 },
  },
  {
    index: 6,
    name: 'zero_maxRequests_no_nan',
    isPublic: false,
    action: 'allow_after',
    input: { config: { maxRequests: 0, windowMs: 1000 }, user: 'u1', allowAt: [], checkAt: 100 },
    expected: { allowed: false, remaining: 0, retryAfterMs: 0 },
  },
  {
    index: 7,
    name: 'invalid_userId_rejected',
    isPublic: false,
    action: 'invalid_users',
    input: { config: { maxRequests: 3, windowMs: 1000 }, t: 100 },
    expected: { emptyAllowed: false, nullAllowed: false },
  },
  {
    index: 8,
    name: 'burst_and_partial_refill',
    isPublic: false,
    action: 'burst_refill',
    input: { config: { maxRequests: 2, windowMs: 500 }, user: 'u1', t1: 100, t2: 200, t3: 300, t4: 650 },
    expected: { r1: true, r2: true, r3: false, rem: 1, r4Allowed: true, r4Remaining: 0 },
  },
];

function buildJavaWorker(): string {
  return `import java.io.*;
import java.nio.charset.StandardCharsets;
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

  private static int extractInt(String json, String key, int fallback) {
    Pattern p = Pattern.compile("\\"" + Pattern.quote(key) + "\\"\\\\s*:\\\\s*(-?\\\\d+)");
    Matcher m = p.matcher(json);
    return m.find() ? Integer.parseInt(m.group(1)) : fallback;
  }

  private static String dispatch(String action, String req) {
    switch (action) {
      case "normalize_pair": {
        String raw = extractString(req, "raw", "");
        String a = BookingEngine.normalizeTier(raw);
        String b = BookingEngine.normalizeTier(null);
        return "{\\"gold\\":\\"" + esc(a) + "\\",\\"nil\\":\\"" + esc(b) + "\\"}";
      }
      case "book_single": {
        BookingEngine eng = new BookingEngine();
        boolean ok = eng.bookSlot(extractString(req, "room", "room-A"), extractInt(req, "s", 0), extractInt(req, "e", 0));
        return String.valueOf(ok);
      }
      case "book_two": {
        BookingEngine eng = new BookingEngine();
        boolean first = eng.bookSlot(extractString(req, "r1", "room-A"), extractInt(req, "s1", 0), extractInt(req, "e1", 0));
        boolean second = eng.bookSlot(extractString(req, "r2", "room-A"), extractInt(req, "s2", 0), extractInt(req, "e2", 0));
        return "{\\"first\\":" + first + ",\\"second\\":" + second + "}";
      }
      case "book_three_invalid": {
        BookingEngine eng = new BookingEngine();
        boolean a = eng.bookSlot("room-A", extractInt(req, "s1", 0), extractInt(req, "e1", 0));
        boolean b = eng.bookSlot("room-A", extractInt(req, "s2", 0), extractInt(req, "e2", 0));
        boolean c = eng.bookSlot("room-A", extractInt(req, "s3", 0), extractInt(req, "e3", 0));
        return "{\\"zeroLen\\":" + a + ",\\"negStart\\":" + b + ",\\"gt24\\":" + c + "}";
      }
      case "book_isolate": {
        BookingEngine eng = new BookingEngine();
        boolean a1 = eng.bookSlot(extractString(req, "r1", "room-A"), extractInt(req, "s1", 9), extractInt(req, "e1", 11));
        boolean b1 = eng.bookSlot(extractString(req, "r2", "room-B"), extractInt(req, "s1", 9), extractInt(req, "e1", 11));
        boolean a2 = eng.bookSlot(extractString(req, "r1", "room-A"), extractInt(req, "s2", 10), extractInt(req, "e2", 12));
        return "{\\"a1\\":" + a1 + ",\\"b1\\":" + b1 + ",\\"aOverlap\\":" + a2 + "}";
      }
      case "refund_dyn": {
        BookingEngine eng = new BookingEngine();
        String tier = new String(extractString(req, "tier", "STANDARD"));
        int refund = eng.calculateRefundCents(extractInt(req, "paid", 0), tier, extractInt(req, "hours", 0));
        return String.valueOf(refund);
      }
      case "refund_pair": {
        BookingEngine eng = new BookingEngine();
        int r1 = eng.calculateRefundCents(extractInt(req, "paid", 0), extractString(req, "t1", "GOLD"), extractInt(req, "h1", 0));
        int r2 = eng.calculateRefundCents(extractInt(req, "paid", 0), extractString(req, "t2", "STANDARD"), extractInt(req, "h2", 0));
        return "{\\"r1\\":" + r1 + ",\\"r2\\":" + r2 + "}";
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
        String val = dispatch(action, line);
        proto.write("{\\"id\\":\\"" + esc(reqId) + "\\",\\"ok\\":true,\\"value\\":" + val + "}\\n");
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
}

const JAVA_JUDGE_CASES: DebugJudgeCase[] = [
  {
    index: 1,
    name: 'normalizeTier_handles_whitespace_and_null',
    isPublic: true,
    action: 'normalize_pair',
    input: { raw: '  gold ' },
    expected: { gold: 'GOLD', nil: 'STANDARD' },
  },
  {
    index: 2,
    name: 'bookSlot_initializes_new_room',
    isPublic: true,
    action: 'book_single',
    input: { room: 'room-A', s: 10, e: 12 },
    expected: true,
  },
  {
    index: 3,
    name: 'intervalsOverlap_allows_back_to_back',
    isPublic: true,
    action: 'book_two',
    input: { r1: 'room-A', s1: 10, e1: 12, r2: 'room-A', s2: 12, e2: 14 },
    expected: { first: true, second: true },
  },
  {
    index: 4,
    name: 'calculateRefundCents_gold_string_instance',
    isPublic: false,
    action: 'refund_dyn',
    input: { paid: 10000, tier: 'gold', hours: 24 },
    expected: 10000,
  },
  {
    index: 5,
    name: 'calculateRefundCents_half_refund_no_truncation',
    isPublic: false,
    action: 'refund_dyn',
    input: { paid: 10000, tier: 'STANDARD', hours: 12 },
    expected: 5000,
  },
  {
    index: 6,
    name: 'bookSlot_rejects_invalid_hours',
    isPublic: false,
    action: 'book_three_invalid',
    input: { s1: 14, e1: 14, s2: -1, e2: 5, s3: 20, e3: 25 },
    expected: { zeroLen: false, negStart: false, gt24: false },
  },
  {
    index: 7,
    name: 'bookSlot_isolates_different_rooms',
    isPublic: false,
    action: 'book_isolate',
    input: { r1: 'room-A', r2: 'room-B', s1: 9, e1: 11, s2: 10, e2: 12 },
    expected: { a1: true, b1: true, aOverlap: false },
  },
  {
    index: 8,
    name: 'calculateRefundCents_under_12h_zero',
    isPublic: false,
    action: 'refund_pair',
    input: { paid: 10000, t1: 'GOLD', h1: 11, t2: 'STANDARD', h2: 0 },
    expected: { r1: 0, r2: 0 },
  },
];

function buildCppWorker(): string {
  return `#include "log_aggregator.cpp"

#include <iomanip>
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
    ssize_t off = 0;
    ssize_t len = static_cast<ssize_t>(out.size());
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

  static std::vector<LogEntry> getLogs(const std::string& j) {
    std::vector<LogEntry> res;
    auto p = j.find("\\"logs\\"");
    if (p == std::string::npos) return res;
    auto a1 = j.find('[', p);
    auto a2 = j.find(']', a1 == std::string::npos ? 0 : a1);
    if (a1 == std::string::npos || a2 == std::string::npos) return res;
    std::size_t pos = a1 + 1;
    while (pos < a2) {
      auto o1 = j.find('{', pos);
      if (o1 == std::string::npos || o1 >= a2) break;
      auto o2 = j.find('}', o1);
      if (o2 == std::string::npos || o2 > a2) break;
      std::string obj = j.substr(o1, o2 - o1 + 1);
      res.push_back({getString(obj, "s"), static_cast<int>(getInt(obj, "st")), static_cast<int>(getInt(obj, "l"))});
      pos = o2 + 1;
    }
    return res;
  }

  static std::string dispatch(const std::string& action, const std::string& line) {
    if (action == "count_logs") {
      LogAggregator agg;
      for (const auto& e : getLogs(line)) agg.addLog(e);
      return std::to_string(agg.countLogs());
    }
    if (action == "error_rate_pair") {
      LogAggregator agg;
      for (const auto& e : getLogs(line)) agg.addLog(e);
      std::ostringstream ss;
      ss << std::fixed << std::setprecision(4)
         << "{\\"rate\\":" << agg.errorRatePercent(getString(line, "svc"))
         << ",\\"empty\\":" << agg.errorRatePercent(getString(line, "missing")) << "}";
      return ss.str();
    }
    if (action == "error_rate_single") {
      LogAggregator agg;
      for (const auto& e : getLogs(line)) agg.addLog(e);
      std::ostringstream ss;
      ss << std::fixed << std::setprecision(4) << agg.errorRatePercent(getString(line, "svc"));
      return ss.str();
    }
    if (action == "top_slow") {
      LogAggregator agg;
      for (const auto& e : getLogs(line)) agg.addLog(e);
      auto top = agg.topSlowServices(static_cast<std::size_t>(getInt(line, "k")));
      std::ostringstream ss;
      ss << "[";
      for (std::size_t i = 0; i < top.size(); ++i) {
        if (i > 0) ss << ",";
        ss << "\\"" << escJson(top[i].service) << "\\"";
      }
      ss << "]";
      return ss.str();
    }
    if (action == "total_latency_repeat") {
      LogAggregator agg;
      std::string svc = getString(line, "svc", "batch");
      int n = static_cast<int>(getInt(line, "n"));
      int lat = static_cast<int>(getInt(line, "lat"));
      for (int i = 0; i < n; ++i) agg.addLog({svc, 200, lat});
      return std::to_string(agg.totalLatencyMs());
    }
    if (action == "p95_empty_and_seq") {
      LogAggregator emptyAgg;
      LogAggregator agg;
      int n = static_cast<int>(getInt(line, "n"));
      int step = static_cast<int>(getInt(line, "step", 1));
      for (int i = 1; i <= n; ++i) agg.addLog({"svc", 200, i * step});
      return "{\\"empty\\":" + std::to_string(emptyAgg.p95LatencyMs()) + ",\\"p95\\":" + std::to_string(agg.p95LatencyMs()) + "}";
    }
    if (action == "p95_single_and_seq") {
      LogAggregator single;
      single.addLog({"svc", 200, static_cast<int>(getInt(line, "singleVal"))});
      LogAggregator many;
      int n = static_cast<int>(getInt(line, "n"));
      for (int i = 1; i <= n; ++i) many.addLog({"svc", 200, i});
      return "{\\"single\\":" + std::to_string(single.p95LatencyMs()) + ",\\"hundred\\":" + std::to_string(many.p95LatencyMs()) + "}";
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
      std::string value = cdx_worker::dispatch(action, line);
      cdx_worker::writeReply("{\\"id\\":\\"" + cdx_worker::escJson(reqId) + "\\",\\"ok\\":true,\\"value\\":" + value + "}");
    } catch (const std::exception& e) {
      cdx_worker::writeReply("{\\"id\\":\\"" + cdx_worker::escJson(reqId) + "\\",\\"ok\\":false,\\"error\\":\\"" + cdx_worker::escJson(e.what()) + "\\"}");
    } catch (...) {
      cdx_worker::writeReply("{\\"id\\":\\"" + cdx_worker::escJson(reqId) + "\\",\\"ok\\":false,\\"error\\":\\"Unknown exception\\"}");
    }
  }
  return 0;
}
`;
}

const CPP_JUDGE_CASES: DebugJudgeCase[] = [
  {
    index: 1,
    name: 'addLog_ignores_negative_latency',
    isPublic: true,
    action: 'count_logs',
    input: { logs: [{ s: 'auth', st: 200, l: -5 }, { s: 'auth', st: 200, l: 15 }] },
    expected: 1,
  },
  {
    index: 2,
    name: 'errorRatePercent_handles_fractional_and_empty',
    isPublic: true,
    action: 'error_rate_pair',
    input: {
      logs: [
        { s: 'api', st: 200, l: 10 },
        { s: 'api', st: 502, l: 20 },
        { s: 'api', st: 200, l: 30 },
        { s: 'api', st: 200, l: 40 },
      ],
      svc: 'api',
      missing: 'missing',
    },
    expected: { rate: 25.0, empty: 0.0 },
    tolerance: 0.01,
  },
  {
    index: 3,
    name: 'topSlowServices_descending_and_k_bounded',
    isPublic: true,
    action: 'top_slow',
    input: {
      logs: [
        { s: 'fast', st: 200, l: 10 },
        { s: 'slow', st: 200, l: 300 },
        { s: 'mid', st: 200, l: 100 },
      ],
      k: 2,
    },
    expected: ['slow', 'mid'],
  },
  {
    index: 4,
    name: 'totalLatencyMs_prevents_int32_overflow',
    isPublic: false,
    action: 'total_latency_repeat',
    input: { svc: 'batch', n: 300, lat: 10000000 },
    expected: 3000000000,
  },
  {
    index: 5,
    name: 'p95LatencyMs_nearest_rank_and_empty',
    isPublic: false,
    action: 'p95_empty_and_seq',
    input: { n: 20, step: 10 },
    expected: { empty: 0, p95: 190 },
  },
  {
    index: 6,
    name: 'p95LatencyMs_single_and_hundred_items',
    isPublic: false,
    action: 'p95_single_and_seq',
    input: { singleVal: 42, n: 100 },
    expected: { single: 42, hundred: 95 },
  },
  {
    index: 7,
    name: 'topSlowServices_k_larger_than_services',
    isPublic: false,
    action: 'top_slow',
    input: {
      logs: [{ s: 'alpha', st: 200, l: 50 }, { s: 'beta', st: 200, l: 50 }],
      k: 10,
    },
    expected: ['alpha', 'beta'],
  },
  {
    index: 8,
    name: 'errorRatePercent_500_threshold_inclusive',
    isPublic: false,
    action: 'error_rate_single',
    input: {
      logs: [{ s: 'pay', st: 499, l: 10 }, { s: 'pay', st: 500, l: 10 }],
      svc: 'pay',
    },
    expected: 50.0,
    tolerance: 0.01,
  },
];

const RAW_MULTI_LANGUAGE: LegacyProblemSeed[] = [
  {
    taskId: 'debug-py-order-processor-01',
    title: 'Checkout & Coupon Engine Repair',
    description:
      'Fix the e-commerce checkout calculator in order_processor.py so cart normalization, coupon discounts, basis-point tax calculation, and checkout summaries strictly satisfy all documented contracts and edge cases (empty carts, non-positive quantities, case-insensitive/unknown coupons, and flat discount clamping).',
    difficulty: 'MEDIUM',
    language: 'python',
    basePoints: 150,
    timeLimitSec: 4,
    memoryLimitMb: 128,
    tags: ['python', 'debugging', 'dict', 'precision'],
    buggyCode: `"""
order_processor.py - E-commerce cart normalization, coupon, and tax module.
Fix all seeded defects without changing public function signatures.
"""

from typing import Dict, List, Any


def normalize_cart(items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    Merge duplicate SKUs by summing quantities and ignore entries with qty <= 0.

    Contract:
    - Each valid item has {"sku": str, "price": float, "qty": int}.
    - Duplicate SKUs must combine into a single dict with summed qty.
    - Entries with qty <= 0 must be skipped.
    """
    merged: Dict[str, Dict[str, Any]] = {}
    for item in items:
        sku = str(item.get("sku", "")).strip()
        price = float(item.get("price", 0.0))
        qty = int(item.get("qty", 0))
        if not sku or qty <= 0:
            continue

        merged[sku] = {
            "sku": sku,
            "price": price,
            "qty": qty,
        }

    return list(merged.values())


def compute_subtotal(items: List[Dict[str, Any]]) -> float:
    """
    Compute the rounded subtotal (2 decimals) for already-normalized cart items.
    Returns 0.0 when the list is empty.
    """
    if not items:
        return 0.0

    total = 0.0
    for item in items:
        total += float(item["price"]) * int(item["qty"])
    return round(total, 2)


def apply_coupon(
    subtotal: float,
    coupon_code: str,
    coupons: Dict[str, Dict[str, Any]],
) -> float:
    """
    Apply a PERCENT or FLAT coupon to subtotal.

    Contract:
    - If subtotal <= 0, return 0.0 immediately.
    - coupon_code matching must trim whitespace and be case-insensitive.
    - Unknown or empty coupon codes must return round(subtotal, 2) safely.
    - Discounted totals must never drop below 0.0.
    """
    if subtotal <= 0:
        return 0.0
    if not coupon_code or not coupon_code.strip():
        return round(subtotal, 2)

    rule = coupons[coupon_code]
    rule_type = rule.get("type", "").upper()
    value = float(rule.get("value", 0.0))

    if rule_type == "PERCENT":
        discounted = subtotal * (1.0 - value / 100.0)
        return round(max(0.0, discounted), 2)

    if rule_type == "FLAT":
        return round(subtotal - value, 2)

    return round(subtotal, 2)


def calculate_tax(amount: float, tax_rate_bps: int) -> float:
    """
    Calculate tax given an amount and rate in basis points (e.g. 825 = 8.25%).
    Must return 0.0 if amount <= 0 or tax_rate_bps <= 0.
    """
    if amount <= 0 or tax_rate_bps <= 0:
        return 0.0

    rate = tax_rate_bps // 10000
    return round(amount * rate, 2)


def build_checkout_summary(
    items: List[Dict[str, Any]],
    coupon_code: str,
    coupons: Dict[str, Dict[str, Any]],
    tax_rate_bps: int,
) -> Dict[str, Any]:
    """
    Build final checkout summary:
    { item_count (total units), subtotal, discounted, tax, total }.
    """
    normalized = normalize_cart(items)
    subtotal = compute_subtotal(normalized)
    discounted = apply_coupon(subtotal, coupon_code, coupons)
    tax = calculate_tax(discounted, tax_rate_bps)
    total = round(discounted + tax, 2)

    item_count = len(normalized)

    return {
        "item_count": item_count,
        "subtotal": subtotal,
        "discounted": discounted,
        "tax": tax,
        "total": total,
    }
`,
    debugConfig: {
      filename: 'order_processor.py',
      errorLog: `Running public suite (3 tests)...
[PASS] Test 1: compute_subtotal_basic -> 40.0
[FAIL] Test 2: normalize_cart_merges_duplicates -> AssertionError: Got [{'sku': 'A1', 'price': 10.0, 'qty': 3}, {'sku': 'B2', 'price': 5.0, 'qty': 1}]
[FAIL] Test 3: apply_coupon_case_and_unknown ->
  Traceback (most recent call last):
    File "order_processor.py", line 68, in apply_coupon
      rule = coupons[coupon_code]
  KeyError: ' save10 '`,
      symptoms: [
        'Duplicate SKUs overwrite prior quantities instead of accumulating',
        'Coupon lookup crashes on lowercase, padded, or unknown codes',
        'Flat coupons exceeding subtotal produce negative totals',
        'Tax calculation evaluates to 0.0 for basis-point rates below 100%',
        'Summary item_count reports unique SKUs instead of total unit count',
      ],
      baselinePassed: 2,
      bugCount: 5,
      judge: {
        workerFilename: '__cdx_worker.py',
        workerTemplate: buildPythonWorker(),
        cases: PYTHON_JUDGE_CASES,
      },
    },
    testCases: [
      {
        input: `[compute_subtotal_basic]
items = [
  {"sku": "A1", "price": 12.50, "qty": 2},
  {"sku": "B2", "price": 5.00, "qty": 3},
]
compute_subtotal(items)`,
        expected: '40.0',
        isPublic: true,
      },
      {
        input: `[normalize_cart_merges_duplicates]
items = [
  {"sku": "A1", "price": 10.0, "qty": 2},
  {"sku": "B2", "price": 5.0, "qty": 1},
  {"sku": "A1", "price": 10.0, "qty": 3},
]
normalize_cart(items)`,
        expected: '2 unique SKUs:\nA1 qty = 5\nB2 qty = 1',
        isPublic: true,
      },
      {
        input: `[apply_coupon_case_and_unknown]
coupons = {"SAVE10": {"type": "PERCENT", "value": 10}}
apply_coupon(100.0, " save10 ", coupons)
apply_coupon(100.0, "NOPE", coupons)`,
        expected: '90.0\n100.0',
        isPublic: true,
      },
    ],
  },
  {
    taskId: 'debug-js-rate-limiter-01',
    title: 'Sliding-Window Rate Limiter Fix',
    description:
      'Debug rate_limiter.js so sliding-window API throttling isolates per-user buckets, evicts exact boundary timestamps, computes valid retryAfterMs values without NaN, prunes expired entries on read, and handles invalid users or zero limits cleanly.',
    difficulty: 'MEDIUM',
    language: 'javascript',
    basePoints: 150,
    timeLimitSec: 4,
    memoryLimitMb: 128,
    tags: ['javascript', 'debugging', 'sliding-window', 'closures'],
    buggyCode: `/**
 * rate_limiter.js - In-memory sliding-window rate limiter.
 * Fix all seeded defects while keeping createRateLimiter({ maxRequests, windowMs }).
 */

function createRateLimiter(config = {}) {
  const maxRequests = Number.isFinite(config.maxRequests) ? config.maxRequests : 5;
  const windowMs = Number.isFinite(config.windowMs) && config.windowMs > 0 ? config.windowMs : 1000;

  const buckets = new Map();
  const sharedDefaultBucket = [];

  function pruneInPlace(timestamps, nowMs) {
    const windowStart = nowMs - windowMs;
    let writeIdx = 0;
    for (let i = 0; i < timestamps.length; i++) {
      if (timestamps[i] >= windowStart) {
        timestamps[writeIdx++] = timestamps[i];
      }
    }
    timestamps.length = writeIdx;
    return timestamps;
  }

  function validateUserId(userId) {
    return typeof userId === 'string' && userId.trim().length > 0;
  }

  function allowRequest(userId, nowMs) {
    if (!validateUserId(userId)) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs: 0,
        reason: 'INVALID_USER',
      };
    }

    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const existing = buckets.get(userId) || sharedDefaultBucket;
    const active = pruneInPlace(existing, now);

    if (active.length >= maxRequests) {
      buckets.set(userId, active);
      const refTs = active[active.length - 1];
      const retryAfterMs = Math.max(0, refTs + windowMs - now);

      return {
        allowed: false,
        remaining: 0,
        retryAfterMs,
      };
    }

    active.push(now);
    buckets.set(userId, active);

    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - active.length),
      retryAfterMs: 0,
    };
  }

  function getRemaining(userId, nowMs) {
    if (!validateUserId(userId) || maxRequests <= 0) {
      return 0;
    }

    const bucket = buckets.get(userId);
    if (!bucket) {
      return maxRequests;
    }

    return Math.max(0, maxRequests - bucket.length);
  }

  function resetUser(userId) {
    if (!validateUserId(userId)) {
      return false;
    }
    return buckets.delete(userId);
  }

  function getStats() {
    let totalTrackedEvents = 0;
    for (const entries of buckets.values()) {
      totalTrackedEvents += entries.length;
    }
    return {
      trackedUsers: buckets.size,
      totalTrackedEvents,
    };
  }

  return {
    allowRequest,
    getRemaining,
    resetUser,
    getStats,
  };
}

module.exports = { createRateLimiter };
`,
    debugConfig: {
      filename: 'rate_limiter.js',
      errorLog: `Running public suite (3 tests)...
[PASS] Test 1: resetUser_clears_bucket -> reset ok
[FAIL] Test 2: allowRequest_isolates_users -> Error: bob must have isolated bucket, got {"allowed":false,"remaining":0,"retryAfterMs":950}
[FAIL] Test 3: getRemaining_prunes_expired -> Error: Expected 2 remaining after window expired, got 0`,
      symptoms: [
        'Requests from one user leak into another user bucket when buckets initialize',
        'getRemaining reports stale quota after timestamps have expired',
        'Boundary requests at exact now === ts + windowMs are not evicted',
        'retryAfterMs miscalculates wait time or returns NaN when maxRequests <= 0',
      ],
      baselinePassed: 2,
      bugCount: 4,
      judge: {
        workerFilename: '__cdx_worker.js',
        workerTemplate: buildJsWorker(),
        cases: JS_JUDGE_CASES,
      },
    },
    testCases: [
      {
        input: `[resetUser_clears_bucket]
const rl = createRateLimiter({ maxRequests: 2, windowMs: 1000 });
rl.allowRequest("u1", 100)
rl.resetUser("u1")
rl.resetUser("missing")
rl.allowRequest("u1", 200)`,
        expected: 'allowed: true\ntrue\nfalse\nallowed: true',
        isPublic: true,
      },
      {
        input: `[allowRequest_isolates_users]
const rl = createRateLimiter({ maxRequests: 1, windowMs: 1000 });
rl.allowRequest("alice", 100)
rl.allowRequest("bob", 150)`,
        expected: 'alice -> allowed: true\nbob -> allowed: true, remaining: 0',
        isPublic: true,
      },
      {
        input: `[getRemaining_prunes_expired]
const rl = createRateLimiter({ maxRequests: 2, windowMs: 1000 });
rl.allowRequest("u1", 100)
rl.allowRequest("u1", 200)
rl.getRemaining("u1", 1500)`,
        expected: '2',
        isPublic: true,
      },
    ],
  },
  {
    taskId: 'debug-java-booking-engine-01',
    title: 'Booking Slot & Refund Engine Repair',
    description:
      'Fix BookingEngine.java so room reservation initialization, half-open interval overlap checks, tier string normalization/comparison, and cancellation refund calculations pass every public and hidden test without crashing.',
    difficulty: 'MEDIUM',
    language: 'java',
    basePoints: 160,
    timeLimitSec: 5,
    memoryLimitMb: 256,
    tags: ['java', 'debugging', 'collections', 'strings'],
    buggyCode: `import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * BookingEngine.java - Room slot scheduler and refund calculator.
 * Keep class name BookingEngine and public method signatures unchanged.
 * Do not add a main() method inside BookingEngine.
 */
public class BookingEngine {

    private final Map<String, List<int[]>> roomBookings = new HashMap<>();

    /**
     * Normalize membership tier string to uppercase ("STANDARD" if null/blank).
     */
    public static String normalizeTier(String tier) {
        if (tier == null || tier.trim().isEmpty()) {
            return "STANDARD";
        }
        return tier.trim().toUpperCase();
    }

    /**
     * Validate half-open booking window [startHour, endHour) within [0, 24].
     */
    public static boolean isValidSlot(int startHour, int endHour) {
        return startHour >= 0 && endHour <= 24 && startHour < endHour;
    }

    /**
     * Half-open intervals [startA, endA) and [startB, endB) overlap iff
     * startA < endB && startB < endA. Back-to-back slots [10,12) & [12,14) do NOT overlap.
     */
    public static boolean intervalsOverlap(int startA, int endA, int startB, int endB) {
        return startA <= endB && startB <= endA;
    }

    /**
     * Reserve [startHour, endHour) in roomId if valid and free of overlap.
     */
    public boolean bookSlot(String roomId, int startHour, int endHour) {
        if (roomId == null || roomId.trim().isEmpty() || !isValidSlot(startHour, endHour)) {
            return false;
        }

        List<int[]> slots = roomBookings.get(roomId);
        for (int[] existing : slots) {
            if (intervalsOverlap(startHour, endHour, existing[0], existing[1])) {
                return false;
            }
        }

        slots.add(new int[]{startHour, endHour});
        return true;
    }

    /**
     * Return number of booked slots for a given room.
     */
    public int getBookingCount(String roomId) {
        List<int[]> slots = roomBookings.get(roomId);
        return slots == null ? 0 : slots.size();
    }

    /**
     * Compute cancellation refund in cents:
     * - >= 48h before start: 100% refund for all tiers
     * - >= 24h before start for GOLD tier: 100% refund
     * - >= 12h before start: 50% refund
     * - < 12h or paidCents <= 0: 0
     */
    public int calculateRefundCents(int paidCents, String tier, int hoursBeforeStart) {
        if (paidCents <= 0 || hoursBeforeStart < 12) {
            return 0;
        }

        String normalized = normalizeTier(tier);

        if (hoursBeforeStart >= 48) {
            return paidCents;
        }

        if (normalized == "GOLD" && hoursBeforeStart >= 24) {
            return paidCents;
        }

        if (hoursBeforeStart >= 12) {
            return paidCents * (50 / 100);
        }

        return 0;
    }
}
`,
    debugConfig: {
      filename: 'BookingEngine.java',
      errorLog: `Running public suite (3 tests)...
[PASS] Test 1: normalizeTier_handles_whitespace_and_null -> GOLD
[FAIL] Test 2: bookSlot_initializes_new_room -> java.lang.NullPointerException: Cannot invoke "java.util.List.iterator()" because slots is null | at BookingEngine.bookSlot(BookingEngine.java:49)
[FAIL] Test 3: intervalsOverlap_allows_back_to_back -> java.lang.NullPointerException: Cannot invoke "java.util.List.iterator()" because slots is null | at BookingEngine.bookSlot(BookingEngine.java:49)`,
      symptoms: [
        'Booking the first slot for any room throws NullPointerException',
        'Back-to-back bookings like [10,12) and [12,14) are falsely flagged as overlapping',
        'GOLD tier 24h refund check fails depending on String instance',
        '50% cancellation refund at >= 12h truncates to 0 cents',
      ],
      baselinePassed: 3,
      bugCount: 4,
      judge: {
        workerFilename: 'DebugWorker.java',
        workerTemplate: buildJavaWorker(),
        cases: JAVA_JUDGE_CASES,
      },
    },
    testCases: [
      {
        input: `[normalizeTier_handles_whitespace_and_null]
BookingEngine.normalizeTier("  gold ")
BookingEngine.normalizeTier(null)`,
        expected: '"GOLD"\n"STANDARD"',
        isPublic: true,
      },
      {
        input: `[bookSlot_initializes_new_room]
BookingEngine eng = new BookingEngine();
eng.bookSlot("room-A", 10, 12)`,
        expected: 'true',
        isPublic: true,
      },
      {
        input: `[intervalsOverlap_allows_back_to_back]
BookingEngine eng = new BookingEngine();
eng.bookSlot("room-A", 10, 12)
eng.bookSlot("room-A", 12, 14)`,
        expected: 'true\ntrue',
        isPublic: true,
      },
    ],
  },
  {
    taskId: 'debug-cpp-log-aggregator-01',
    title: 'Telemetry Log Aggregator Debug',
    description:
      'Fix LogAggregator in log_aggregator.cpp so error rate calculation avoids integer truncation and divide-by-zero, totalLatencyMs avoids 32-bit overflow, p95LatencyMs follows the nearest-rank formula safely on empty/large inputs, and topSlowServices ranks slowest services descending.',
    difficulty: 'HARD',
    language: 'cpp',
    basePoints: 180,
    timeLimitSec: 3,
    memoryLimitMb: 128,
    tags: ['cpp', 'debugging', 'overflow', 'sorting'],
    buggyCode: `/**
 * log_aggregator.cpp - High-volume telemetry latency & error analyzer.
 * Keep struct/class names and method signatures unchanged.
 * Do not define main(); the arena harness calls LogAggregator directly.
 */

#include <algorithm>
#include <string>
#include <unordered_map>
#include <vector>

struct LogEntry {
    std::string service;
    int status;
    int latencyMs;
};

struct ServiceLatency {
    std::string service;
    double avgLatencyMs;
};

class LogAggregator {
private:
    std::vector<LogEntry> logs_;

public:
    /**
     * Record a telemetry log entry. Entries with negative latencyMs or empty service are ignored.
     */
    void addLog(const LogEntry& entry) {
        if (entry.service.empty() || entry.latencyMs < 0) {
            return;
        }
        logs_.push_back(entry);
    }

    std::size_t countLogs() const {
        return logs_.size();
    }

    /**
     * Return 5xx (status >= 500) error percentage [0.0, 100.0] for a service.
     * Must return 0.0 when no logs exist for that service.
     */
    double errorRatePercent(const std::string& service) const {
        int total = 0;
        int errors = 0;
        for (const auto& entry : logs_) {
            if (entry.service == service) {
                total++;
                if (entry.status >= 500) {
                    errors++;
                }
            }
        }

        if (total == 0) {
            return -1.0;
        }
        return static_cast<double>((errors / total) * 100);
    }

    /**
     * Return total latency sum across all valid logs in milliseconds (64-bit safe).
     */
    long long totalLatencyMs() const {
        int total = 0;
        for (const auto& entry : logs_) {
            total += entry.latencyMs;
        }
        return static_cast<long long>(total);
    }

    /**
     * Return 95th percentile latency using 0-based nearest-rank index:
     * idx = ((95 * N + 99) / 100) - 1. Returns 0 when no logs exist.
     */
    int p95LatencyMs() const {
        std::vector<int> values;
        values.reserve(logs_.size());
        for (const auto& entry : logs_) {
            values.push_back(entry.latencyMs);
        }
        if (values.empty()) {
            return -1;
        }
        std::sort(values.begin(), values.end());

        std::size_t idx = static_cast<std::size_t>(0.95 * values.size());
        if (idx >= values.size()) {
            idx = values.size() - 1;
        }
        return values[idx];
    }

    /**
     * Return top-k slowest services ordered by highest avgLatencyMs descending
     * (tie-break by service name ascending). Must clamp safely if k > service count.
     */
    std::vector<ServiceLatency> topSlowServices(std::size_t k) const {
        std::unordered_map<std::string, std::pair<long long, int>> stats;
        for (const auto& entry : logs_) {
            stats[entry.service].first += entry.latencyMs;
            stats[entry.service].second += 1;
        }

        std::vector<ServiceLatency> ranked;
        ranked.reserve(stats.size());
        for (const auto& kv : stats) {
            double avg = static_cast<double>(kv.second.first) / kv.second.second;
            ranked.push_back({kv.first, avg});
        }

        std::sort(ranked.begin(), ranked.end(), [](const ServiceLatency& a, const ServiceLatency& b) {
            if (a.avgLatencyMs != b.avgLatencyMs) {
                return a.avgLatencyMs < b.avgLatencyMs;
            }
            return a.service < b.service;
        });

        if (k < ranked.size()) {
            ranked.resize(k);
        }
        return ranked;
    }
};
`,
    debugConfig: {
      filename: 'log_aggregator.cpp',
      errorLog: `Running public suite (3 tests)...
[PASS] Test 1: addLog_ignores_negative_latency -> count=1
[FAIL] Test 2: errorRatePercent_handles_fractional_and_empty -> Expected 25.0%, got 0.000000
[FAIL] Test 3: topSlowServices_descending_and_k_bounded -> Expected slow then mid, got fast`,
      symptoms: [
        'errorRatePercent returns wrong empty sentinel (-1.0) and truncates decimal percentages',
        'totalLatencyMs overflows 32-bit int on large telemetry batches',
        'p95LatencyMs returns -1 on empty logs and shifts nearest-rank index off-by-one',
        'topSlowServices orders fastest services first instead of slowest first',
      ],
      baselinePassed: 2,
      bugCount: 4,
      judge: {
        workerFilename: '__cdx_worker.cpp',
        workerTemplate: buildCppWorker(),
        cases: CPP_JUDGE_CASES,
      },
    },
    testCases: [
      {
        input: `[addLog_ignores_negative_latency]
LogAggregator agg;
agg.addLog({"auth", 200, -5});
agg.addLog({"auth", 200, 15});
agg.countLogs()`,
        expected: '1',
        isPublic: true,
      },
      {
        input: `[errorRatePercent_handles_fractional_and_empty]
LogAggregator agg;
agg.addLog({"api", 200, 10});
agg.addLog({"api", 502, 20});
agg.addLog({"api", 200, 30});
agg.addLog({"api", 200, 40});
agg.errorRatePercent("api")
agg.errorRatePercent("missing")`,
        expected: '25.0\n0.0',
        isPublic: true,
      },
      {
        input: `[topSlowServices_descending_and_k_bounded]
LogAggregator agg;
agg.addLog({"fast", 200, 10});
agg.addLog({"slow", 200, 300});
agg.addLog({"mid", 200, 100});
agg.topSlowServices(2)`,
        expected: '["slow", "mid"]',
        isPublic: true,
      },
    ],
  },
];

function parsePublicExamples(testCases: LegacyTestCaseSeed[]): PublicExampleSeed[] {
  return testCases
    .filter((tc) => tc.isPublic)
    .map((tc, idx) => {
      const m = tc.input.match(/^\[([^\]]+)\]\s*([\s\S]*)$/);
      return {
        index: idx + 1,
        name: m ? m[1] : `case_${idx + 1}`,
        input: m ? m[2].trim() : tc.input.trim(),
        expected: tc.expected,
      };
    });
}


export const MULTI_LANGUAGE_PROBLEMS: DebugProblemSeed[] = RAW_MULTI_LANGUAGE.map((p) => ({
  taskId: p.taskId,
  title: p.title,
  description: p.description,
  difficulty: p.difficulty,
  basePoints: p.basePoints,
  tags: p.tags,
  cases: p.debugConfig.judge.cases,
  variants: [
    {
      language: p.language,
      filename: p.debugConfig.filename,
      description: p.description,
      starterCode: p.buggyCode,
      workerFilename: p.debugConfig.judge.workerFilename,
      workerCode: p.debugConfig.judge.workerTemplate,
      errorLog: p.debugConfig.errorLog,
      symptoms: p.debugConfig.symptoms,
      publicExamples: parsePublicExamples(p.testCases),
      baselinePassed: p.debugConfig.baselinePassed,
      bugCount: p.debugConfig.bugCount,
      timeLimitSec: p.timeLimitSec,
      memoryLimitMb: p.memoryLimitMb,
    },
    ...(EXTRA_VARIANTS_BY_TASK[p.taskId] ?? []),
  ],
}));
