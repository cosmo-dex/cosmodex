import type { DebugVariantSeed } from './types';

const JS_WORKER = `const fs = require('node:fs');
const readline = require('node:readline');
const _writeSync = fs.writeSync.bind(fs);
const _jsonStringify = JSON.stringify.bind(JSON);
const mod = require('./order_processor.js');

function send(obj) {
  _writeSync(3, _jsonStringify(obj) + '\\n');
}

function dispatch(action, inp) {
  if (action === 'compute_subtotal') {
    return mod.computeSubtotal(inp.items);
  }
  if (action === 'normalize_cart_summary') {
    const got = mod.normalizeCart(inp.items);
    const bySku = {};
    for (const item of got) {
      bySku[item.sku] = Number(item.qty);
    }
    return { count: Object.keys(bySku).length, bySku };
  }
  if (action === 'apply_coupon_pair') {
    return {
      first: mod.applyCoupon(inp.subtotal, inp.code1, inp.coupons),
      second: mod.applyCoupon(inp.subtotal, inp.code2, inp.coupons),
    };
  }
  if (action === 'apply_coupon') {
    return mod.applyCoupon(inp.subtotal, inp.code, inp.coupons);
  }
  if (action === 'calculate_tax') {
    return mod.calculateTax(inp.amount, inp.bps);
  }
  if (action === 'build_checkout_summary') {
    const s = mod.buildCheckoutSummary(inp.items, inp.code, inp.coupons, inp.bps);
    return {
      item_count: s.itemCount,
      subtotal: s.subtotal,
      discounted: s.discounted,
      tax: s.tax,
      total: s.total,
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

  private static double extractDouble(String json, String key, double fallback) {
    Pattern p = Pattern.compile("\\"" + Pattern.quote(key) + "\\"\\\\s*:\\\\s*(-?\\\\d+(?:\\\\.\\\\d+)?)");
    Matcher m = p.matcher(json);
    return m.find() ? Double.parseDouble(m.group(1)) : fallback;
  }

  private static int extractInt(String json, String key, int fallback) {
    return (int) Math.round(extractDouble(json, key, fallback));
  }

  private static List<OrderProcessor.CartItem> extractItems(String json) {
    List<OrderProcessor.CartItem> out = new ArrayList<>();
    int k = json.indexOf("\\"items\\"");
    if (k < 0) return out;
    int a1 = json.indexOf('[', k);
    int a2 = json.indexOf(']', a1);
    if (a1 < 0 || a2 < 0) return out;
    Matcher obj = Pattern.compile("\\\\{[^}]*\\\\}").matcher(json.substring(a1, a2 + 1));
    while (obj.find()) {
      String part = obj.group();
      out.add(new OrderProcessor.CartItem(
        extractString(part, "sku", ""),
        extractDouble(part, "price", 0.0),
        extractInt(part, "qty", 0)
      ));
    }
    return out;
  }

  private static Map<String, OrderProcessor.CouponRule> defaultCoupons() {
    Map<String, OrderProcessor.CouponRule> map = new HashMap<>();
    map.put("SAVE10", new OrderProcessor.CouponRule("PERCENT", 10.0));
    map.put("VIP25", new OrderProcessor.CouponRule("PERCENT", 25.0));
    map.put("FLAT15", new OrderProcessor.CouponRule("FLAT", 15.0));
    return map;
  }

  private static String dispatch(String action, String line) {
    Map<String, OrderProcessor.CouponRule> coupons = defaultCoupons();
    switch (action) {
      case "compute_subtotal":
        return String.valueOf(OrderProcessor.computeSubtotal(extractItems(line)));
      case "normalize_cart_summary": {
        List<OrderProcessor.CartItem> got = OrderProcessor.normalizeCart(extractItems(line));
        Map<String, Integer> bySku = new LinkedHashMap<>();
        for (OrderProcessor.CartItem it : got) {
          bySku.put(it.sku, it.qty);
        }
        List<String> pairs = new ArrayList<>();
        for (Map.Entry<String, Integer> e : bySku.entrySet()) {
          pairs.add("\\"" + esc(e.getKey()) + "\\":" + e.getValue());
        }
        return "{\\"count\\":" + bySku.size() + ",\\"bySku\\":{" + String.join(",", pairs) + "}}";
      }
      case "apply_coupon_pair": {
        double sub = extractDouble(line, "subtotal", 0.0);
        double first = OrderProcessor.applyCoupon(sub, extractString(line, "code1", ""), coupons);
        double second = OrderProcessor.applyCoupon(sub, extractString(line, "code2", ""), coupons);
        return "{\\"first\\":" + first + ",\\"second\\":" + second + "}";
      }
      case "apply_coupon":
        return String.valueOf(OrderProcessor.applyCoupon(extractDouble(line, "subtotal", 0.0), extractString(line, "code", ""), coupons));
      case "calculate_tax":
        return String.valueOf(OrderProcessor.calculateTax(extractDouble(line, "amount", 0.0), extractInt(line, "bps", 0)));
      case "build_checkout_summary": {
        OrderProcessor.CheckoutSummary s = OrderProcessor.buildCheckoutSummary(
          extractItems(line),
          extractString(line, "code", ""),
          coupons,
          extractInt(line, "bps", 0)
        );
        return "{\\"item_count\\":" + s.itemCount
          + ",\\"subtotal\\":" + s.subtotal
          + ",\\"discounted\\":" + s.discounted
          + ",\\"tax\\":" + s.tax
          + ",\\"total\\":" + s.total + "}";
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

const CPP_WORKER = `#include "order_processor.cpp"

#include <iomanip>
#include <iostream>
#include <map>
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

  static double getDouble(const std::string& j, const std::string& key, double fallback = 0.0) {
    std::string needle = "\\"" + key + "\\"";
    auto p = j.find(needle);
    if (p == std::string::npos) return fallback;
    p = j.find(':', p + needle.size());
    if (p == std::string::npos) return fallback;
    ++p;
    while (p < j.size() && (j[p] == ' ' || j[p] == '\\t')) ++p;
    std::size_t end = p;
    if (end < j.size() && j[end] == '-') ++end;
    while (end < j.size() && ((j[end] >= '0' && j[end] <= '9') || j[end] == '.')) ++end;
    if (end == p) return fallback;
    return std::stod(j.substr(p, end - p));
  }

  static std::vector<CartItem> getItems(const std::string& j) {
    std::vector<CartItem> res;
    auto p = j.find("\\"items\\"");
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
      res.push_back({getString(obj, "sku"), getDouble(obj, "price"), static_cast<int>(getDouble(obj, "qty"))});
      pos = o2 + 1;
    }
    return res;
  }

  static std::unordered_map<std::string, CouponRule> defaultCoupons() {
    return {
      {"SAVE10", {"PERCENT", 10.0}},
      {"VIP25", {"PERCENT", 25.0}},
      {"FLAT15", {"FLAT", 15.0}},
    };
  }

  static std::string dispatch(const std::string& action, const std::string& line) {
    auto coupons = defaultCoupons();
    std::ostringstream ss;
    ss << std::fixed << std::setprecision(4);
    if (action == "compute_subtotal") {
      ss << computeSubtotal(getItems(line));
      return ss.str();
    }
    if (action == "normalize_cart_summary") {
      auto got = normalizeCart(getItems(line));
      std::map<std::string, int> bySku;
      for (const auto& it : got) bySku[it.sku] = it.qty;
      ss << "{\\"count\\":" << bySku.size() << ",\\"bySku\\":{";
      bool first = true;
      for (const auto& kv : bySku) {
        if (!first) ss << ",";
        first = false;
        ss << "\\"" << escJson(kv.first) << "\\":" << kv.second;
      }
      ss << "}}";
      return ss.str();
    }
    if (action == "apply_coupon_pair") {
      double sub = getDouble(line, "subtotal");
      ss << "{\\"first\\":" << applyCoupon(sub, getString(line, "code1"), coupons)
         << ",\\"second\\":" << applyCoupon(sub, getString(line, "code2"), coupons) << "}";
      return ss.str();
    }
    if (action == "apply_coupon") {
      ss << applyCoupon(getDouble(line, "subtotal"), getString(line, "code"), coupons);
      return ss.str();
    }
    if (action == "calculate_tax") {
      ss << calculateTax(getDouble(line, "amount"), static_cast<int>(getDouble(line, "bps")));
      return ss.str();
    }
    if (action == "build_checkout_summary") {
      auto s = buildCheckoutSummary(getItems(line), getString(line, "code"), coupons, static_cast<int>(getDouble(line, "bps")));
      ss << "{\\"item_count\\":" << s.itemCount
         << ",\\"subtotal\\":" << s.subtotal
         << ",\\"discounted\\":" << s.discounted
         << ",\\"tax\\":" << s.tax
         << ",\\"total\\":" << s.total << "}";
      return ss.str();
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

export const ORDER_PROCESSOR_EXTRA_VARIANTS: DebugVariantSeed[] = [
  {
    language: 'javascript',
    filename: 'order_processor.js',
    description:
      'Fix the e-commerce checkout calculator in order_processor.js so normalizeCart, applyCoupon, calculateTax, and buildCheckoutSummary satisfy all documented contracts and edge cases (empty carts, non-positive quantities, case-insensitive/unknown coupons, basis-point tax calculation, and flat discount clamping).',
    workerFilename: '__cdx_worker.js',
    workerCode: JS_WORKER,
    timeLimitSec: 4,
    memoryLimitMb: 128,
    baselinePassed: 2,
    bugCount: 5,
    starterCode: `/**
 * order_processor.js - E-commerce cart normalization, coupon, and tax module.
 * Fix all seeded defects without changing exported function signatures.
 */

function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * Merge duplicate SKUs by summing quantities and ignore entries with qty <= 0.
 * Each valid item has { sku, price, qty }.
 */
function normalizeCart(items) {
  const merged = new Map();
  for (const item of items || []) {
    const sku = String(item.sku || '').trim();
    const price = Number(item.price || 0);
    const qty = parseInt(item.qty || 0, 10);
    if (!sku || qty <= 0) {
      continue;
    }

    merged.set(sku, { sku, price, qty });
  }
  return Array.from(merged.values());
}

/**
 * Compute the rounded subtotal (2 decimals) for already-normalized cart items.
 * Returns 0.0 when the list is empty.
 */
function computeSubtotal(items) {
  if (!items || items.length === 0) {
    return 0.0;
  }
  let total = 0.0;
  for (const item of items) {
    total += Number(item.price) * parseInt(item.qty, 10);
  }
  return round2(total);
}

/**
 * Apply a PERCENT or FLAT coupon to subtotal.
 * - If subtotal <= 0, return 0.0 immediately.
 * - couponCode matching must trim whitespace and be case-insensitive.
 * - Unknown or empty coupon codes must return round2(subtotal) safely.
 * - Discounted totals must never drop below 0.0.
 */
function applyCoupon(subtotal, couponCode, coupons) {
  if (subtotal <= 0) {
    return 0.0;
  }
  if (!couponCode || !couponCode.trim()) {
    return round2(subtotal);
  }

  const rule = coupons[couponCode];
  const ruleType = rule.type.toUpperCase();
  const value = Number(rule.value || 0);

  if (ruleType === 'PERCENT') {
    return round2(Math.max(0.0, subtotal * (1.0 - value / 100.0)));
  }

  if (ruleType === 'FLAT') {
    return round2(subtotal - value);
  }

  return round2(subtotal);
}

/**
 * Calculate tax given an amount and rate in basis points (e.g. 825 = 8.25%).
 * Must return 0.0 if amount <= 0 or taxRateBps <= 0.
 */
function calculateTax(amount, taxRateBps) {
  if (amount <= 0 || taxRateBps <= 0) {
    return 0.0;
  }
  const rate = Math.floor(taxRateBps / 10000);
  return round2(amount * rate);
}

/**
 * Build final checkout summary:
 * { itemCount (total units), subtotal, discounted, tax, total }.
 */
function buildCheckoutSummary(items, couponCode, coupons, taxRateBps) {
  const normalized = normalizeCart(items);
  const subtotal = computeSubtotal(normalized);
  const discounted = applyCoupon(subtotal, couponCode, coupons);
  const tax = calculateTax(discounted, taxRateBps);
  const total = round2(discounted + tax);
  const itemCount = normalized.length;

  return { itemCount, subtotal, discounted, tax, total };
}

module.exports = {
  normalizeCart,
  computeSubtotal,
  applyCoupon,
  calculateTax,
  buildCheckoutSummary,
};
`,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: compute_subtotal_basic -> 40
[FAIL] Case 2: normalize_cart_merges_duplicates -> Expected count=2, A1.qty=5, B2.qty=1; got A1.qty=3
[FAIL] Case 3: apply_coupon_case_and_unknown -> TypeError: Cannot read properties of undefined (reading 'type') at applyCoupon (order_processor.js:60)`,
    symptoms: [
      'Duplicate SKUs overwrite prior quantities instead of accumulating',
      'Coupon lookup crashes on lowercase, padded, or unknown codes',
      'Flat coupons exceeding subtotal produce negative totals',
      'Tax calculation evaluates to 0.0 for basis-point rates below 100%',
      'Summary itemCount reports unique SKUs instead of total unit count',
    ],
    publicExamples: [
      {
        index: 1,
        name: 'compute_subtotal_basic',
        input: `computeSubtotal([\n  { sku: "A1", price: 12.50, qty: 2 },\n  { sku: "B2", price: 5.00, qty: 3 },\n])`,
        expected: '40.0',
      },
      {
        index: 2,
        name: 'normalize_cart_merges_duplicates',
        input: `normalizeCart([\n  { sku: "A1", price: 10.0, qty: 2 },\n  { sku: "B2", price: 5.0, qty: 1 },\n  { sku: "A1", price: 10.0, qty: 3 },\n])`,
        expected: '2 unique SKUs:\nA1 qty = 5\nB2 qty = 1',
      },
      {
        index: 3,
        name: 'apply_coupon_case_and_unknown',
        input: `const coupons = { SAVE10: { type: "PERCENT", value: 10 } };\napplyCoupon(100.0, " save10 ", coupons)\napplyCoupon(100.0, "NOPE", coupons)`,
        expected: '90.0\n100.0',
      },
    ],
  },
  {
    language: 'java',
    filename: 'OrderProcessor.java',
    description:
      'Fix the e-commerce checkout calculator in OrderProcessor.java so normalizeCart, applyCoupon, calculateTax, and buildCheckoutSummary satisfy all documented contracts and edge cases (empty carts, non-positive quantities, case-insensitive/unknown coupons, basis-point tax calculation, and flat discount clamping).',
    workerFilename: 'DebugWorker.java',
    workerCode: JAVA_WORKER,
    timeLimitSec: 5,
    memoryLimitMb: 256,
    baselinePassed: 2,
    bugCount: 5,
    starterCode: `import java.util.*;

/**
 * OrderProcessor.java - E-commerce cart normalization, coupon, and tax module.
 * Keep class/record names and public method signatures unchanged.
 * Do not add a main() method inside OrderProcessor.
 */
public class OrderProcessor {

    public static class CartItem {
        public String sku;
        public double price;
        public int qty;

        public CartItem(String sku, double price, int qty) {
            this.sku = sku;
            this.price = price;
            this.qty = qty;
        }
    }

    public static class CouponRule {
        public String type;
        public double value;

        public CouponRule(String type, double value) {
            this.type = type;
            this.value = value;
        }
    }

    public static class CheckoutSummary {
        public int itemCount;
        public double subtotal;
        public double discounted;
        public double tax;
        public double total;

        public CheckoutSummary(int itemCount, double subtotal, double discounted, double tax, double total) {
            this.itemCount = itemCount;
            this.subtotal = subtotal;
            this.discounted = discounted;
            this.tax = tax;
            this.total = total;
        }
    }

    private static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }

    /**
     * Merge duplicate SKUs by summing quantities and skip items with qty <= 0.
     */
    public static List<CartItem> normalizeCart(List<CartItem> items) {
        Map<String, CartItem> merged = new LinkedHashMap<>();
        if (items == null) {
            return new ArrayList<>();
        }
        for (CartItem item : items) {
            String sku = item.sku == null ? "" : item.sku.trim();
            if (sku.isEmpty() || item.qty <= 0) {
                continue;
            }
            merged.put(sku, new CartItem(sku, item.price, item.qty));
        }
        return new ArrayList<>(merged.values());
    }

    /**
     * Compute rounded subtotal (2 decimals) for normalized items.
     */
    public static double computeSubtotal(List<CartItem> items) {
        if (items == null || items.isEmpty()) {
            return 0.0;
        }
        double total = 0.0;
        for (CartItem item : items) {
            total += item.price * item.qty;
        }
        return round2(total);
    }

    /**
     * Apply PERCENT or FLAT coupon (trim + uppercase match; unknown returns subtotal; clamp >= 0.0).
     */
    public static double applyCoupon(double subtotal, String couponCode, Map<String, CouponRule> coupons) {
        if (subtotal <= 0) {
            return 0.0;
        }
        if (couponCode == null || couponCode.trim().isEmpty()) {
            return round2(subtotal);
        }
        CouponRule rule = coupons.get(couponCode);
        String type = rule.type.toUpperCase();
        if ("PERCENT".equals(type)) {
            return round2(Math.max(0.0, subtotal * (1.0 - rule.value / 100.0)));
        }
        if ("FLAT".equals(type)) {
            return round2(subtotal - rule.value);
        }
        return round2(subtotal);
    }

    /**
     * Calculate tax given an amount and rate in basis points (825 = 8.25%).
     */
    public static double calculateTax(double amount, int taxRateBps) {
        if (amount <= 0 || taxRateBps <= 0) {
            return 0.0;
        }
        double rate = taxRateBps / 10000;
        return round2(amount * rate);
    }

    /**
     * Build final checkout summary with itemCount equal to total unit quantities.
     */
    public static CheckoutSummary buildCheckoutSummary(
        List<CartItem> items,
        String couponCode,
        Map<String, CouponRule> coupons,
        int taxRateBps
    ) {
        List<CartItem> normalized = normalizeCart(items);
        double subtotal = computeSubtotal(normalized);
        double discounted = applyCoupon(subtotal, couponCode, coupons);
        double tax = calculateTax(discounted, taxRateBps);
        double total = round2(discounted + tax);
        int itemCount = normalized.size();
        return new CheckoutSummary(itemCount, subtotal, discounted, tax, total);
    }
}
`,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: compute_subtotal_basic -> 40.0
[FAIL] Case 2: normalize_cart_merges_duplicates -> Expected A1.qty=5, got A1.qty=3
[FAIL] Case 3: apply_coupon_case_and_unknown -> java.lang.NullPointerException: Cannot read field "type" because "<local4>" is null at OrderProcessor.applyCoupon(OrderProcessor.java:95)`,
    symptoms: [
      'Duplicate SKUs overwrite prior quantities instead of accumulating',
      'Coupon lookup crashes on lowercase, padded, or unknown codes',
      'Flat coupons exceeding subtotal produce negative totals',
      'Tax calculation evaluates to 0.0 for basis-point rates below 100%',
      'Summary itemCount reports unique SKUs instead of total unit count',
    ],
    publicExamples: [
      {
        index: 1,
        name: 'compute_subtotal_basic',
        input: `OrderProcessor.computeSubtotal(List.of(\n  new CartItem("A1", 12.50, 2),\n  new CartItem("B2", 5.00, 3)\n))`,
        expected: '40.0',
      },
      {
        index: 2,
        name: 'normalize_cart_merges_duplicates',
        input: `OrderProcessor.normalizeCart(List.of(\n  new CartItem("A1", 10.0, 2),\n  new CartItem("B2", 5.0, 1),\n  new CartItem("A1", 10.0, 3)\n))`,
        expected: '2 unique SKUs:\nA1 qty = 5\nB2 qty = 1',
      },
      {
        index: 3,
        name: 'apply_coupon_case_and_unknown',
        input: `OrderProcessor.applyCoupon(100.0, " save10 ", coupons)\nOrderProcessor.applyCoupon(100.0, "NOPE", coupons)`,
        expected: '90.0\n100.0',
      },
    ],
  },
  {
    language: 'cpp',
    filename: 'order_processor.cpp',
    description:
      'Fix the e-commerce checkout calculator in order_processor.cpp so normalizeCart, applyCoupon, calculateTax, and buildCheckoutSummary satisfy all documented contracts and edge cases (empty carts, non-positive quantities, case-insensitive/unknown coupons, basis-point tax calculation, and flat discount clamping).',
    workerFilename: '__cdx_worker.cpp',
    workerCode: CPP_WORKER,
    timeLimitSec: 3,
    memoryLimitMb: 128,
    baselinePassed: 2,
    bugCount: 5,
    starterCode: `/**
 * order_processor.cpp - E-commerce cart normalization, coupon, and tax module.
 * Keep struct names and function signatures unchanged. Do not define main().
 */

#include <algorithm>
#include <cctype>
#include <cmath>
#include <string>
#include <unordered_map>
#include <vector>

struct CartItem {
    std::string sku;
    double price;
    int qty;
};

struct CouponRule {
    std::string type;
    double value;
};

struct CheckoutSummary {
    int itemCount;
    double subtotal;
    double discounted;
    double tax;
    double total;
};

static double round2(double v) {
    return std::round(v * 100.0) / 100.0;
}

static std::string trimStr(const std::string& s) {
    std::size_t a = 0;
    while (a < s.size() && std::isspace(static_cast<unsigned char>(s[a]))) a++;
    std::size_t b = s.size();
    while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1]))) b--;
    return s.substr(a, b - a);
}

/**
 * Merge duplicate SKUs by summing quantities and ignore entries with qty <= 0.
 */
std::vector<CartItem> normalizeCart(const std::vector<CartItem>& items) {
    std::unordered_map<std::string, CartItem> merged;
    for (const auto& item : items) {
        std::string sku = trimStr(item.sku);
        if (sku.empty() || item.qty <= 0) {
            continue;
        }
        merged[sku] = {sku, item.price, item.qty};
    }
    std::vector<CartItem> out;
    out.reserve(merged.size());
    for (const auto& kv : merged) {
        out.push_back(kv.second);
    }
    return out;
}

/**
 * Compute rounded subtotal (2 decimals) for normalized items.
 */
double computeSubtotal(const std::vector<CartItem>& items) {
    if (items.empty()) {
        return 0.0;
    }
    double total = 0.0;
    for (const auto& item : items) {
        total += item.price * item.qty;
    }
    return round2(total);
}

/**
 * Apply PERCENT or FLAT coupon (trim + uppercase match; unknown returns subtotal; clamp >= 0.0).
 */
double applyCoupon(
    double subtotal,
    const std::string& couponCode,
    const std::unordered_map<std::string, CouponRule>& coupons
) {
    if (subtotal <= 0.0) {
        return 0.0;
    }
    if (trimStr(couponCode).empty()) {
        return round2(subtotal);
    }
    const CouponRule& rule = coupons.at(couponCode);
    std::string type = rule.type;
    std::transform(type.begin(), type.end(), type.begin(), [](unsigned char c) { return std::toupper(c); });

    if (type == "PERCENT") {
        return round2(std::max(0.0, subtotal * (1.0 - rule.value / 100.0)));
    }
    if (type == "FLAT") {
        return round2(subtotal - rule.value);
    }
    return round2(subtotal);
}

/**
 * Calculate tax given an amount and rate in basis points (825 = 8.25%).
 */
double calculateTax(double amount, int taxRateBps) {
    if (amount <= 0.0 || taxRateBps <= 0) {
        return 0.0;
    }
    double rate = taxRateBps / 10000;
    return round2(amount * rate);
}

/**
 * Build final checkout summary with itemCount equal to total unit quantities.
 */
CheckoutSummary buildCheckoutSummary(
    const std::vector<CartItem>& items,
    const std::string& couponCode,
    const std::unordered_map<std::string, CouponRule>& coupons,
    int taxRateBps
) {
    auto normalized = normalizeCart(items);
    double subtotal = computeSubtotal(normalized);
    double discounted = applyCoupon(subtotal, couponCode, coupons);
    double tax = calculateTax(discounted, taxRateBps);
    double total = round2(discounted + tax);
    int itemCount = static_cast<int>(normalized.size());
    return {itemCount, subtotal, discounted, tax, total};
}
`,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: compute_subtotal_basic -> 40.0
[FAIL] Case 2: normalize_cart_merges_duplicates -> Expected A1.qty=5, got A1.qty=3
[FAIL] Case 3: apply_coupon_case_and_unknown -> unordered_map::at`,
    symptoms: [
      'Duplicate SKUs overwrite prior quantities instead of accumulating',
      'Coupon lookup crashes on lowercase, padded, or unknown codes',
      'Flat coupons exceeding subtotal produce negative totals',
      'Tax calculation evaluates to 0.0 for basis-point rates below 100%',
      'Summary itemCount reports unique SKUs instead of total unit count',
    ],
    publicExamples: [
      {
        index: 1,
        name: 'compute_subtotal_basic',
        input: `computeSubtotal({\n  {"A1", 12.50, 2},\n  {"B2", 5.00, 3}\n})`,
        expected: '40.0',
      },
      {
        index: 2,
        name: 'normalize_cart_merges_duplicates',
        input: `normalizeCart({\n  {"A1", 10.0, 2},\n  {"B2", 5.0, 1},\n  {"A1", 10.0, 3}\n})`,
        expected: '2 unique SKUs:\nA1 qty = 5\nB2 qty = 1',
      },
      {
        index: 3,
        name: 'apply_coupon_case_and_unknown',
        input: `applyCoupon(100.0, " save10 ", coupons)\napplyCoupon(100.0, "NOPE", coupons)`,
        expected: '90.0\n100.0',
      },
    ],
  },
];
