import { Prisma, PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

export interface DebugHarnessConfig {
  runTemplate: string;
  submitTemplate: string;
}

export interface DebugProblemConfig {
  filename: string;
  errorLog: string;
  symptoms: string[];
  baselinePassed: number;
  bugCount: number;
  harness: DebugHarnessConfig;
}

interface DebugTestCaseSeed {
  input: string;
  expected: string;
  isPublic: boolean;
}

interface DebugProblemSeed {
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
  debugConfig: DebugProblemConfig;
  testCases: DebugTestCaseSeed[];
}

function buildPythonHarness(publicOnly: boolean): string {
  return `{{USER_CODE}}

import json as _cdx_json
import traceback as _cdx_tb

def _cdx_approx(a, b, tol=1e-2):
    return abs(float(a) - float(b)) <= tol

def _cdx_run():
    coupons = {
        "SAVE10": {"type": "PERCENT", "value": 10},
        "VIP25": {"type": "PERCENT", "value": 25},
        "FLAT15": {"type": "FLAT", "value": 15.0},
    }

    def t1():
        items = [{"sku": "A1", "price": 12.50, "qty": 2}, {"sku": "B2", "price": 5.00, "qty": 3}]
        got = compute_subtotal(items)
        assert _cdx_approx(got, 40.00), f"Expected 40.00, got {got}"
        return str(got)

    def t2():
        items = [
            {"sku": "A1", "price": 10.0, "qty": 2},
            {"sku": "B2", "price": 5.0, "qty": 1},
            {"sku": "A1", "price": 10.0, "qty": 3},
        ]
        got = normalize_cart(items)
        by_sku = {x["sku"]: x for x in got}
        assert len(by_sku) == 2 and by_sku["A1"]["qty"] == 5 and by_sku["B2"]["qty"] == 1, f"Got {got}"
        return f"A1.qty={by_sku['A1']['qty']}, B2.qty={by_sku['B2']['qty']}"

    def t3():
        got_lower = apply_coupon(100.0, " save10 ", coupons)
        got_unknown = apply_coupon(100.0, "NOPE", coupons)
        assert _cdx_approx(got_lower, 90.0), f"Lowercase coupon failed: got {got_lower}"
        assert _cdx_approx(got_unknown, 100.0), f"Unknown coupon failed: got {got_unknown}"
        return f"save10={got_lower}, unknown={got_unknown}"

    def t4():
        got = apply_coupon(10.0, "FLAT15", coupons)
        assert _cdx_approx(got, 0.0), f"Expected clamped 0.0, got {got}"
        return str(got)

    def t5():
        got = calculate_tax(100.0, 825)
        assert _cdx_approx(got, 8.25), f"Expected 8.25, got {got}"
        return str(got)

    def t6():
        items = [
            {"sku": "A1", "price": 20.0, "qty": 2},
            {"sku": "A1", "price": 20.0, "qty": 1},
            {"sku": "C3", "price": 10.0, "qty": 2},
        ]
        summary = build_checkout_summary(items, "SAVE10", coupons, 1000)
        assert summary["item_count"] == 5, f"Expected item_count=5, got {summary}"
        assert _cdx_approx(summary["subtotal"], 80.0), f"Subtotal mismatch: {summary}"
        assert _cdx_approx(summary["discounted"], 72.0), f"Discounted mismatch: {summary}"
        assert _cdx_approx(summary["tax"], 7.20), f"Tax mismatch: {summary}"
        assert _cdx_approx(summary["total"], 79.20), f"Total mismatch: {summary}"
        return f"count={summary['item_count']}, total={summary['total']}"

    def t7():
        summary = build_checkout_summary([], "FLAT15", coupons, 825)
        assert summary["item_count"] == 0 and _cdx_approx(summary["total"], 0.0), f"Got {summary}"
        return f"count={summary['item_count']}, total={summary['total']}"

    def t8():
        items = [
            {"sku": "A1", "price": 10.0, "qty": 0},
            {"sku": "B2", "price": 15.0, "qty": -2},
            {"sku": "C3", "price": 25.0, "qty": 2},
        ]
        summary = build_checkout_summary(items, "", coupons, 500)
        assert summary["item_count"] == 2 and _cdx_approx(summary["total"], 52.50), f"Got {summary}"
        return f"count={summary['item_count']}, total={summary['total']}"

    all_tests = [
        (1, "compute_subtotal_basic", True, t1),
        (2, "normalize_cart_merges_duplicates", True, t2),
        (3, "apply_coupon_case_and_unknown", True, t3),
        (4, "apply_coupon_flat_clamps_to_zero", False, t4),
        (5, "calculate_tax_basis_points", False, t5),
        (6, "build_checkout_summary_full", False, t6),
        (7, "empty_cart_checkout", False, t7),
        (8, "ignore_non_positive_qty", False, t8),
    ]
    selected = [t for t in all_tests if t[2]] if ${publicOnly ? 'True' : 'False'} else all_tests
    cases = []
    passed = 0
    for idx, name, is_pub, fn in selected:
        try:
            actual = fn()
            passed += 1
            cases.append({"index": idx, "name": name, "passed": True, "isPublic": is_pub, "actual": actual, "error": ""})
        except Exception as exc:
            tb_lines = _cdx_tb.format_exc().strip().splitlines()
            short_err = " | ".join(tb_lines[-3:]) if tb_lines else str(exc)
            cases.append({"index": idx, "name": name, "passed": False, "isPublic": is_pub, "actual": "", "error": short_err})
    print(f"__CDX_{{NONCE}}__:" + _cdx_json.dumps({"passedCount": passed, "totalCount": len(selected), "cases": cases}))

_cdx_run()
`;
}

function buildJsHarness(publicOnly: boolean): string {
  return `const module = { exports: {} };
const exports = module.exports;

{{USER_CODE}}

(function _cdxRun() {
  const _factory = typeof createRateLimiter === 'function'
    ? createRateLimiter
    : (module.exports && (module.exports.createRateLimiter || module.exports));

  function assert(cond, msg) {
    if (!cond) throw new Error(msg || 'Assertion failed');
  }

  function t1() {
    const rl = _factory({ maxRequests: 2, windowMs: 1000 });
    assert(rl.allowRequest('u1', 100).allowed === true, 'first request should pass');
    assert(rl.resetUser('u1') === true, 'resetUser should return true for active user');
    assert(rl.resetUser('missing') === false, 'resetUser should return false for unknown user');
    assert(rl.allowRequest('u1', 200).allowed === true, 'post-reset request should pass');
    return 'reset ok';
  }

  function t2() {
    const rl = _factory({ maxRequests: 1, windowMs: 1000 });
    const a1 = rl.allowRequest('alice', 100);
    const b1 = rl.allowRequest('bob', 150);
    assert(a1.allowed === true, 'alice first request should pass');
    assert(b1.allowed === true && b1.remaining === 0, 'bob must have isolated bucket, got ' + JSON.stringify(b1));
    return JSON.stringify(b1);
  }

  function t3() {
    const rl = _factory({ maxRequests: 2, windowMs: 1000 });
    rl.allowRequest('u1', 100);
    rl.allowRequest('u1', 200);
    const rem = rl.getRemaining('u1', 1500);
    assert(rem === 2, 'Expected 2 remaining after window expired, got ' + rem);
    return 'remaining=' + rem;
  }

  function t4() {
    const rl = _factory({ maxRequests: 2, windowMs: 1000 });
    rl.allowRequest('u1', 100);
    rl.allowRequest('u1', 500);
    const atBoundary = rl.allowRequest('u1', 1100);
    assert(atBoundary.allowed === true && atBoundary.remaining === 0, 'Expected ts=100 expired at 1100, got ' + JSON.stringify(atBoundary));
    return JSON.stringify(atBoundary);
  }

  function t5() {
    const rl = _factory({ maxRequests: 2, windowMs: 1000 });
    rl.allowRequest('u1', 100);
    rl.allowRequest('u1', 400);
    const denied = rl.allowRequest('u1', 500);
    assert(denied.allowed === false, 'Expected 3rd request denied');
    assert(denied.retryAfterMs === 600, 'Expected retryAfterMs=600 from oldest ts=100, got ' + denied.retryAfterMs);
    return 'retryAfterMs=' + denied.retryAfterMs;
  }

  function t6() {
    const rl = _factory({ maxRequests: 0, windowMs: 1000 });
    const res = rl.allowRequest('u1', 100);
    assert(res.allowed === false && res.remaining === 0 && Number.isFinite(res.retryAfterMs) && res.retryAfterMs === 0,
      'Expected clean zero-limit denial, got ' + JSON.stringify(res));
    return JSON.stringify(res);
  }

  function t7() {
    const rl = _factory({ maxRequests: 3, windowMs: 1000 });
    const emptyRes = rl.allowRequest('', 100);
    const nullRes = rl.allowRequest(null, 100);
    assert(emptyRes.allowed === false && nullRes.allowed === false, 'Invalid userId must be rejected');
    return 'invalid user rejected';
  }

  function t8() {
    const rl = _factory({ maxRequests: 2, windowMs: 500 });
    assert(rl.allowRequest('u1', 100).allowed === true, '100 ok');
    assert(rl.allowRequest('u1', 200).allowed === true, '200 ok');
    assert(rl.allowRequest('u1', 300).allowed === false, '300 blocked');
    assert(rl.getRemaining('u1', 650) === 1, 'Expected 1 remaining at 650');
    const afterRefill = rl.allowRequest('u1', 650);
    assert(afterRefill.allowed === true && afterRefill.remaining === 0, '650 should allow 1 slot');
    return 'refill ok';
  }

  const allTests = [
    [1, 'resetUser_clears_bucket', true, t1],
    [2, 'allowRequest_isolates_users', true, t2],
    [3, 'getRemaining_prunes_expired', true, t3],
    [4, 'sliding_window_exact_boundary', false, t4],
    [5, 'retryAfterMs_uses_oldest_timestamp', false, t5],
    [6, 'zero_maxRequests_no_nan', false, t6],
    [7, 'invalid_userId_rejected', false, t7],
    [8, 'burst_and_partial_refill', false, t8],
  ];
  const selected = ${publicOnly ? 'allTests.filter(t => t[2])' : 'allTests'};
  const cases = [];
  let passed = 0;
  for (const [idx, name, isPub, fn] of selected) {
    try {
      const actual = fn();
      passed++;
      cases.push({ index: idx, name, passed: true, isPublic: isPub, actual: String(actual), error: '' });
    } catch (err) {
      const stackLine = err && err.stack ? String(err.stack).split('\\n').slice(0, 2).join(' | ') : String(err);
      cases.push({ index: idx, name, passed: false, isPublic: isPub, actual: '', error: stackLine });
    }
  }
  console.log('__CDX_{{NONCE}}__:' + JSON.stringify({ passedCount: passed, totalCount: selected.length, cases }));
})();
`;
}

function buildJavaHarness(publicOnly: boolean): string {
  return `{{USER_CODE}}

class DebugHarness {
  private static String esc(String s) {
    if (s == null) return "";
    return s.replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"").replace("\\n", " ").replace("\\r", "");
  }

  private static void check(boolean cond, String msg) {
    if (!cond) throw new RuntimeException(msg);
  }

  public static void main(String[] args) {
    boolean publicOnly = ${publicOnly ? 'true' : 'false'};
    String[] names = {
      "normalizeTier_handles_whitespace_and_null",
      "bookSlot_initializes_new_room",
      "intervalsOverlap_allows_back_to_back",
      "calculateRefundCents_gold_string_instance",
      "calculateRefundCents_half_refund_no_truncation",
      "bookSlot_rejects_invalid_hours",
      "bookSlot_isolates_different_rooms",
      "calculateRefundCents_under_12h_zero"
    };
    boolean[] isPub = { true, true, true, false, false, false, false, false };

    java.util.List<String> jsonCases = new java.util.ArrayList<>();
    int passed = 0;
    int total = 0;

    for (int i = 0; i < names.length; i++) {
      if (publicOnly && !isPub[i]) continue;
      total++;
      String actual = "";
      String err = "";
      boolean ok = false;
      try {
        switch (i) {
          case 0: {
            check("GOLD".equals(BookingEngine.normalizeTier("  gold ")), "trim/upper failed");
            check("STANDARD".equals(BookingEngine.normalizeTier(null)), "null fallback failed");
            actual = BookingEngine.normalizeTier(" gold ");
            break;
          }
          case 1: {
            BookingEngine eng = new BookingEngine();
            boolean booked = eng.bookSlot("room-A", 10, 12);
            check(booked, "Expected first booking to succeed");
            actual = "booked=" + booked;
            break;
          }
          case 2: {
            BookingEngine eng = new BookingEngine();
            check(eng.bookSlot("room-A", 10, 12), "10-12 should succeed");
            boolean second = eng.bookSlot("room-A", 12, 14);
            check(second, "Back-to-back [12,14) after [10,12) should succeed");
            actual = "backToBack=" + second;
            break;
          }
          case 3: {
            BookingEngine eng = new BookingEngine();
            String goldDyn = new String("gold");
            int refund = eng.calculateRefundCents(10000, goldDyn, 24);
            check(refund == 10000, "Expected 10000 for GOLD at 24h, got " + refund);
            actual = String.valueOf(refund);
            break;
          }
          case 4: {
            BookingEngine eng = new BookingEngine();
            int refund = eng.calculateRefundCents(10000, "STANDARD", 12);
            check(refund == 5000, "Expected 5000 for 50% refund at 12h, got " + refund);
            actual = String.valueOf(refund);
            break;
          }
          case 5: {
            BookingEngine eng = new BookingEngine();
            check(!eng.bookSlot("room-A", 14, 14), "Zero-length slot must fail");
            check(!eng.bookSlot("room-A", -1, 5), "Negative start must fail");
            check(!eng.bookSlot("room-A", 20, 25), "Hour > 24 must fail");
            actual = "invalid hours rejected";
            break;
          }
          case 6: {
            BookingEngine eng = new BookingEngine();
            check(eng.bookSlot("room-A", 9, 11), "room-A failed");
            check(eng.bookSlot("room-B", 9, 11), "room-B should be independent");
            check(!eng.bookSlot("room-A", 10, 12), "room-A overlap must fail");
            actual = "room isolation ok";
            break;
          }
          case 7: {
            BookingEngine eng = new BookingEngine();
            int r1 = eng.calculateRefundCents(10000, "GOLD", 11);
            int r2 = eng.calculateRefundCents(10000, "STANDARD", 0);
            check(r1 == 0 && r2 == 0, "Expected 0 refund <12h, got " + r1 + "," + r2);
            actual = "0";
            break;
          }
        }
        ok = true;
        passed++;
      } catch (Throwable t) {
        java.io.StringWriter sw = new java.io.StringWriter();
        t.printStackTrace(new java.io.PrintWriter(sw));
        String full = sw.toString();
        String[] lines = full.split("\\n");
        err = lines.length >= 2 ? (lines[0].trim() + " | " + lines[1].trim()) : full;
      }
      jsonCases.add("{\\"index\\":" + (i + 1) + ",\\"name\\":\\"" + names[i] + "\\",\\"passed\\":" + ok
        + ",\\"isPublic\\":" + isPub[i] + ",\\"actual\\":\\"" + esc(actual) + "\\",\\"error\\":\\"" + esc(err) + "\\"}");
    }
    System.out.println("__CDX_{{NONCE}}__:{\\"passedCount\\":" + passed + ",\\"totalCount\\":" + total
      + ",\\"cases\\":[" + String.join(",", jsonCases) + "]}");
  }
}
`;
}

function buildCppHarness(publicOnly: boolean): string {
  return `{{USER_CODE}}

#include <cmath>
#include <functional>
#include <iostream>
#include <sstream>
#include <stdexcept>

namespace cdx_harness {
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

  static void check(bool cond, const std::string& msg) {
    if (!cond) throw std::runtime_error(msg);
  }
}

int main() {
  using namespace cdx_harness;
  bool publicOnly = ${publicOnly ? 'true' : 'false'};

  struct TestDef {
    int index;
    const char* name;
    bool isPublic;
    std::function<std::string()> fn;
  };

  std::vector<TestDef> tests = {
    {1, "addLog_ignores_negative_latency", true, []() -> std::string {
      LogAggregator agg;
      agg.addLog({"auth", 200, -5});
      agg.addLog({"auth", 200, 15});
      check(agg.countLogs() == 1, "Expected 1 valid log, got " + std::to_string(agg.countLogs()));
      return "count=1";
    }},
    {2, "errorRatePercent_handles_fractional_and_empty", true, []() -> std::string {
      LogAggregator agg;
      agg.addLog({"api", 200, 10});
      agg.addLog({"api", 502, 20});
      agg.addLog({"api", 200, 30});
      agg.addLog({"api", 200, 40});
      double rate = agg.errorRatePercent("api");
      double emptyRate = agg.errorRatePercent("missing");
      check(std::fabs(rate - 25.0) < 0.01, "Expected 25.0%, got " + std::to_string(rate));
      check(std::fabs(emptyRate - 0.0) < 0.01, "Expected 0.0% for missing service");
      return "rate=" + std::to_string(rate);
    }},
    {3, "topSlowServices_descending_and_k_bounded", true, []() -> std::string {
      LogAggregator agg;
      agg.addLog({"fast", 200, 10});
      agg.addLog({"slow", 200, 300});
      agg.addLog({"mid", 200, 100});
      auto top = agg.topSlowServices(2);
      check(top.size() == 2, "Expected 2 services");
      check(top[0].service == "slow" && top[1].service == "mid", "Expected slow then mid, got " + top[0].service);
      return top[0].service + "," + top[1].service;
    }},
    {4, "totalLatencyMs_prevents_int32_overflow", false, []() -> std::string {
      LogAggregator agg;
      for (int i = 0; i < 300; ++i) {
        agg.addLog({"batch", 200, 10000000});
      }
      long long total = agg.totalLatencyMs();
      check(total == 3000000000LL, "Expected 3000000000, got " + std::to_string(total));
      return std::to_string(total);
    }},
    {5, "p95LatencyMs_nearest_rank_and_empty", false, []() -> std::string {
      LogAggregator emptyAgg;
      check(emptyAgg.p95LatencyMs() == 0, "Empty p95 must be 0");
      LogAggregator agg;
      for (int i = 1; i <= 20; ++i) {
        agg.addLog({"svc", 200, i * 10});
      }
      int p95 = agg.p95LatencyMs();
      check(p95 == 190, "Expected p95=190 (index 18 for N=20), got " + std::to_string(p95));
      return std::to_string(p95);
    }},
    {6, "p95LatencyMs_single_and_hundred_items", false, []() -> std::string {
      LogAggregator single;
      single.addLog({"svc", 200, 42});
      check(single.p95LatencyMs() == 42, "Single item p95 must be 42");
      LogAggregator hundred;
      for (int i = 1; i <= 100; ++i) hundred.addLog({"svc", 200, i});
      check(hundred.p95LatencyMs() == 95, "100-item p95 must be 95, got " + std::to_string(hundred.p95LatencyMs()));
      return "95";
    }},
    {7, "topSlowServices_k_larger_than_services", false, []() -> std::string {
      LogAggregator agg;
      agg.addLog({"alpha", 200, 50});
      agg.addLog({"beta", 200, 50});
      auto top = agg.topSlowServices(10);
      check(top.size() == 2 && top[0].service == "alpha" && top[1].service == "beta", "Tie-break / k bound failed");
      return "size=2";
    }},
    {8, "errorRatePercent_500_threshold_inclusive", false, []() -> std::string {
      LogAggregator agg;
      agg.addLog({"pay", 499, 10});
      agg.addLog({"pay", 500, 10});
      double rate = agg.errorRatePercent("pay");
      check(std::fabs(rate - 50.0) < 0.01, "Expected 50.0%, got " + std::to_string(rate));
      return "50.0";
    }}
  };

  std::ostringstream out;
  int passed = 0;
  int total = 0;
  out << "[";
  bool first = true;
  for (const auto& t : tests) {
    if (publicOnly && !t.isPublic) continue;
    total++;
    if (!first) out << ",";
    first = false;
    std::string actual, err;
    bool ok = false;
    try {
      actual = t.fn();
      ok = true;
      passed++;
    } catch (const std::exception& e) {
      err = e.what();
    } catch (...) {
      err = "Unknown exception";
    }
    out << "{\\"index\\":" << t.index << ",\\"name\\":\\"" << t.name << "\\",\\"passed\\":" << (ok ? "true" : "false")
        << ",\\"isPublic\\":" << (t.isPublic ? "true" : "false") << ",\\"actual\\":\\"" << escJson(actual)
        << "\\",\\"error\\":\\"" << escJson(err) << "\\"}";
  }
  out << "]";
  std::cout << "__CDX_{{NONCE}}__:{\\"passedCount\\":" << passed << ",\\"totalCount\\":" << total
            << ",\\"cases\\":" << out.str() << "}" << std::endl;
  return 0;
}
`;
}

const DEBUG_PROBLEMS: DebugProblemSeed[] = [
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

        # Bug 1: overwrites existing SKU entry instead of accumulating qty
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

    # Bug 2: direct lookup without normalizing whitespace/case or handling unknown codes
    rule = coupons[coupon_code]
    rule_type = rule.get("type", "").upper()
    value = float(rule.get("value", 0.0))

    if rule_type == "PERCENT":
        discounted = subtotal * (1.0 - value / 100.0)
        return round(max(0.0, discounted), 2)

    if rule_type == "FLAT":
        # Bug 3: flat discount is not clamped at 0.0 when value > subtotal
        return round(subtotal - value, 2)

    return round(subtotal, 2)


def calculate_tax(amount: float, tax_rate_bps: int) -> float:
    """
    Calculate tax given an amount and rate in basis points (e.g. 825 = 8.25%).
    Must return 0.0 if amount <= 0 or tax_rate_bps <= 0.
    """
    if amount <= 0 or tax_rate_bps <= 0:
        return 0.0

    # Bug 4: integer floor division truncates rates < 10000 bps to 0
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

    # Bug 5: counts unique SKUs instead of summing total unit quantities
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
      harness: {
        runTemplate: buildPythonHarness(true),
        submitTemplate: buildPythonHarness(false),
      },
    },
    testCases: [
      { input: '[compute_subtotal_basic] items=[{A1, 12.50, 2}, {B2, 5.00, 3}]', expected: '40.0', isPublic: true },
      { input: '[normalize_cart_merges_duplicates] items=[{A1,10,2},{B2,5,1},{A1,10,3}]', expected: 'A1.qty=5, B2.qty=1', isPublic: true },
      { input: '[apply_coupon_case_and_unknown] subtotal=100, codes=" save10 " / "NOPE"', expected: 'save10=90.0, unknown=100.0', isPublic: true },
      { input: '[apply_coupon_flat_clamps_to_zero] subtotal=10, code="FLAT15"', expected: '0.0', isPublic: false },
      { input: '[calculate_tax_basis_points] amount=100, bps=825', expected: '8.25', isPublic: false },
      { input: '[build_checkout_summary_full] duplicate SKUs + SAVE10 + 1000bps', expected: 'count=5, total=79.2', isPublic: false },
      { input: '[empty_cart_checkout] items=[] + FLAT15 + 825bps', expected: 'count=0, total=0.0', isPublic: false },
      { input: '[ignore_non_positive_qty] qty<=0 filtered out', expected: 'count=2, total=52.5', isPublic: false },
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
  // Bug 1: shared fallback array leaks request history across distinct users
  const sharedDefaultBucket = [];

  function pruneInPlace(timestamps, nowMs) {
    const windowStart = nowMs - windowMs;
    let writeIdx = 0;
    for (let i = 0; i < timestamps.length; i++) {
      // Bug 2: keeps timestamps equal to windowStart instead of strictly inside window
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
      // Bug 3: reads newest timestamp (and yields NaN if active is empty when maxRequests <= 0)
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

    // Bug 4: does not prune expired timestamps before subtracting bucket length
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
      harness: {
        runTemplate: buildJsHarness(true),
        submitTemplate: buildJsHarness(false),
      },
    },
    testCases: [
      { input: '[resetUser_clears_bucket] allow + resetUser("u1") + resetUser("missing")', expected: 'reset ok', isPublic: true },
      { input: '[allowRequest_isolates_users] max=1, alice@100 then bob@150', expected: '{"allowed":true,"remaining":0,"retryAfterMs":0}', isPublic: true },
      { input: '[getRemaining_prunes_expired] 2 reqs @100,200; query @1500 (window=1000)', expected: 'remaining=2', isPublic: true },
      { input: '[sliding_window_exact_boundary] max=2, ts=100,500; req@1100 (window=1000)', expected: '{"allowed":true,"remaining":0,"retryAfterMs":0}', isPublic: false },
      { input: '[retryAfterMs_uses_oldest_timestamp] ts=100,400; blocked@500', expected: 'retryAfterMs=600', isPublic: false },
      { input: '[zero_maxRequests_no_nan] maxRequests=0 returns finite retryAfterMs=0', expected: '{"allowed":false,"remaining":0,"retryAfterMs":0}', isPublic: false },
      { input: '[invalid_userId_rejected] empty/null userId blocked safely', expected: 'invalid user rejected', isPublic: false },
      { input: '[burst_and_partial_refill] partial expiry refills exact 1 slot', expected: 'refill ok', isPublic: false },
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
        // Bug 1: inclusive <= rejects adjacent back-to-back reservations
        return startA <= endB && startB <= endA;
    }

    /**
     * Reserve [startHour, endHour) in roomId if valid and free of overlap.
     */
    public boolean bookSlot(String roomId, int startHour, int endHour) {
        if (roomId == null || roomId.trim().isEmpty() || !isValidSlot(startHour, endHour)) {
            return false;
        }

        // Bug 2: NullPointerException on first booking for a room (never initializes list)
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

        // Bug 3: reference equality (==) fails for dynamically constructed or trimmed strings
        if (normalized == "GOLD" && hoursBeforeStart >= 24) {
            return paidCents;
        }

        if (hoursBeforeStart >= 12) {
            // Bug 4: integer division (50 / 100) evaluates to 0 before multiplying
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
[FAIL] Test 2: bookSlot_initializes_new_room -> java.lang.NullPointerException: Cannot invoke "java.util.List.iterator()" because slots is null | at BookingEngine.bookSlot(BookingEngine.java:51)
[FAIL] Test 3: intervalsOverlap_allows_back_to_back -> java.lang.NullPointerException: Cannot invoke "java.util.List.iterator()" because slots is null | at BookingEngine.bookSlot(BookingEngine.java:51)`,
      symptoms: [
        'Booking the first slot for any room throws NullPointerException',
        'Back-to-back bookings like [10,12) and [12,14) are falsely flagged as overlapping',
        'GOLD tier 24h refund check fails depending on String instance',
        '50% cancellation refund at >= 12h truncates to 0 cents',
      ],
      baselinePassed: 3,
      bugCount: 4,
      harness: {
        runTemplate: buildJavaHarness(true),
        submitTemplate: buildJavaHarness(false),
      },
    },
    testCases: [
      { input: '[normalizeTier_handles_whitespace_and_null] "  gold " & null', expected: 'GOLD', isPublic: true },
      { input: '[bookSlot_initializes_new_room] bookSlot("room-A", 10, 12)', expected: 'booked=true', isPublic: true },
      { input: '[intervalsOverlap_allows_back_to_back] [10,12) then [12,14)', expected: 'backToBack=true', isPublic: true },
      { input: '[calculateRefundCents_gold_string_instance] new String("gold") @ 24h', expected: '10000', isPublic: false },
      { input: '[calculateRefundCents_half_refund_no_truncation] STANDARD @ 12h', expected: '5000', isPublic: false },
      { input: '[bookSlot_rejects_invalid_hours] [14,14), [-1,5), [20,25)', expected: 'invalid hours rejected', isPublic: false },
      { input: '[bookSlot_isolates_different_rooms] room-A vs room-B [9,11)', expected: 'room isolation ok', isPublic: false },
      { input: '[calculateRefundCents_under_12h_zero] GOLD @ 11h, STANDARD @ 0h', expected: '0', isPublic: false },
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

        // Bug 1: returns -1.0 when empty instead of 0.0 + integer division truncates decimals
        if (total == 0) {
            return -1.0;
        }
        return static_cast<double>((errors / total) * 100);
    }

    /**
     * Return total latency sum across all valid logs in milliseconds (64-bit safe).
     */
    long long totalLatencyMs() const {
        // Bug 2: 32-bit int accumulator overflows past ~2.14e9 ms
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
        // Bug 3: returns -1 instead of 0 when empty and uses truncated 0.95 * N (off-by-one)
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
                // Bug 4: sorts ascending (fastest first) instead of descending (slowest first)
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
      harness: {
        runTemplate: buildCppHarness(true),
        submitTemplate: buildCppHarness(false),
      },
    },
    testCases: [
      { input: '[addLog_ignores_negative_latency] {auth,200,-5}, {auth,200,15}', expected: 'count=1', isPublic: true },
      { input: '[errorRatePercent_handles_fractional_and_empty] 1/4 errors + "missing"', expected: 'rate=25.000000', isPublic: true },
      { input: '[topSlowServices_descending_and_k_bounded] fast=10, slow=300, mid=100, k=2', expected: 'slow,mid', isPublic: true },
      { input: '[totalLatencyMs_prevents_int32_overflow] 300 logs x 10,000,000ms', expected: '3000000000', isPublic: false },
      { input: '[p95LatencyMs_nearest_rank_and_empty] empty + 20 sequential logs', expected: '190', isPublic: false },
      { input: '[p95LatencyMs_single_and_hundred_items] N=1 (42) and N=100 (1..100)', expected: '95', isPublic: false },
      { input: '[topSlowServices_k_larger_than_services] k=10 with 2 tied services', expected: 'size=2', isPublic: false },
      { input: '[errorRatePercent_500_threshold_inclusive] status 499 vs 500', expected: '50.0', isPublic: false },
    ],
  },
];

async function seedDebugProblems() {
  for (const problem of DEBUG_PROBLEMS) {
    const existing = await prisma.battle_problems.findFirst({
      where: {
        task_id: problem.taskId,
        problem_type: 'debug',
      },
      select: { id: true },
    });

    const starterCodesJson: Prisma.InputJsonValue = {
      [problem.language]: problem.buggyCode,
    };
    const debugConfigJson = problem.debugConfig as unknown as Prisma.InputJsonValue;
    const tagsJson = problem.tags as unknown as Prisma.InputJsonValue;

    const problemId = await prisma.$transaction(async (tx) => {
      let id: string;
      if (existing) {
        const updated = await tx.battle_problems.update({
          where: { id: existing.id },
          data: {
            title: problem.title,
            description: problem.description,
            difficulty: problem.difficulty,
            problem_type: 'debug',
            language: problem.language,
            is_active: true,
            base_points: problem.basePoints,
            time_limit_sec: problem.timeLimitSec,
            memory_limit_mb: problem.memoryLimitMb,
            starter_codes_json: starterCodesJson,
            debug_config_json: debugConfigJson,
            tags_json: tagsJson,
          },
          select: { id: true },
        });
        id = updated.id;
      } else {
        const created = await tx.battle_problems.create({
          data: {
            task_id: problem.taskId,
            title: problem.title,
            description: problem.description,
            difficulty: problem.difficulty,
            problem_type: 'debug',
            language: problem.language,
            is_active: true,
            base_points: problem.basePoints,
            time_limit_sec: problem.timeLimitSec,
            memory_limit_mb: problem.memoryLimitMb,
            starter_codes_json: starterCodesJson,
            debug_config_json: debugConfigJson,
            tags_json: tagsJson,
          },
          select: { id: true },
        });
        id = created.id;
      }

      await tx.battle_test_cases.deleteMany({
        where: { problem_id: id },
      });

      await tx.battle_test_cases.createMany({
        data: problem.testCases.map((tc) => ({
          problem_id: id,
          input: tc.input,
          expected: tc.expected,
          is_public: tc.isPublic,
        })),
      });

      return id;
    });

    const lineCount = problem.buggyCode.trimEnd().split('\n').length;
    console.log(
      `✅ Seeded debug problem [${problem.language}] "${problem.title}" (${problemId}, ${lineCount} lines, ${problem.testCases.length} tests)`
    );
  }
}

async function seedLocalTestUsers() {
  if (process.env.NODE_ENV === 'production') {
    console.warn('⚠️ Skipping --with-local-users because NODE_ENV=production');
    return;
  }

  const localUsers = [
    { username: 'cadet_alpha', email: 'cadet_alpha@local.test' },
    { username: 'cadet_beta', email: 'cadet_beta@local.test' },
  ];

  const passwordHash = await bcrypt.hash('LocalDebugTest!2026', 10);

  for (const u of localUsers) {
    const user = await prisma.users.upsert({
      where: { email: u.email },
      update: {
        username: u.username,
        is_active: true,
        auth_provider: 'email',
        password_hash: passwordHash,
      },
      create: {
        username: u.username,
        email: u.email,
        password_hash: passwordHash,
        auth_provider: 'email',
        role: 'student',
        experience_level: 'Intermediate',
        is_active: true,
      },
      select: { id: true, username: true },
    });

    await prisma.battle_user_stats.upsert({
      where: { user_id: user.id },
      update: {},
      create: {
        user_id: user.id,
        elo_rating: 1000,
        mcq_elo_rating: 1000,
        debug_elo_rating: 1000,
      },
    });

    console.log(`✅ Local test user ready: ${user.username} (${u.email})`);
  }
}

async function main() {
  const withLocalUsers = process.argv.includes('--with-local-users');
  console.log('🐞 Seeding File Debugging Battle starter problems...');
  await seedDebugProblems();
  if (withLocalUsers) {
    await seedLocalTestUsers();
  }
  console.log('🎉 Debug Battle seed complete.');
}

main()
  .catch((err) => {
    console.error('❌ Error seeding Debug Battles:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
