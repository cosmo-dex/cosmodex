import type { DebugJudgeCase, DebugLanguage, DebugProblemSeed, PublicExampleSeed } from './types';

interface RawSpecializedProblem {
  taskId: string;
  title: string;
  description: string;
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  language: DebugLanguage;
  basePoints: number;
  timeLimitSec: number;
  memoryLimitMb: number;
  tags: string[];
  filename: string;
  buggyCode: string;
  workerFilename: string;
  workerTemplate: string;
  errorLog: string;
  symptoms: string[];
  baselinePassed: number;
  bugCount: number;
  publicExamples: PublicExampleSeed[];
  cases: DebugJudgeCase[];
}

const PY_SPEC_WORKER = `import io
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

import pipeline_runner as _mod


def _send(payload):
    _proto.write(json.dumps(payload) + "\\n")
    _proto.flush()


def _dispatch(action, inp):
    if action == "single_pipeline_hooks":
        p = _mod.TaskPipeline(inp.get("initial"))
        for h in inp.get("add", []):
            p.add_hook(h)
        return p.get_hooks()
    if action == "independent_pipelines":
        p1 = _mod.TaskPipeline()
        for h in inp.get("add1", []):
            p1.add_hook(h)
        p2 = _mod.TaskPipeline()
        return {"p1": p1.get_hooks(), "p2": p2.get_hooks()}
    if action == "merge_tenant_config":
        base = inp["base"]
        merged = _mod.merge_tenant_config(base, inp["overrides"])
        return {"base": base, "merged": merged}
    if action == "build_stage_transforms":
        fns = _mod.build_stage_transforms(inp["factors"])
        x = inp["x"]
        return [fn(x) for fn in fns]
    if action == "summarize_positive_records":
        return _mod.summarize_positive_records(inp["records"])
    if action == "prune_expired_entries":
        cache = dict(inp["cache"])
        return _mod.prune_expired_entries(cache, inp["nowTs"])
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

const JS_SPEC_WORKER = `'use strict';
const fs = require('node:fs');
const readline = require('node:readline');
const _writeSync = fs.writeSync.bind(fs);
const _jsonStringify = JSON.stringify.bind(JSON);
const mod = require('./event_dispatcher.js');

function send(obj) {
  _writeSync(3, _jsonStringify(obj) + '\\n');
}

async function dispatch(action, inp) {
  if (action === 'normalize_options') {
    return mod.normalizeOptions(inp.opts);
  }
  if (action === 'rank_priorities') {
    return mod.rankPriorities(inp.priorities);
  }
  if (action === 'emit_stateful_plugin') {
    const bus = new mod.EventDispatcher();
    const state = {
      count: inp.start || 0,
      priority: 1,
      handle(payload) {
        this.count += payload.delta;
        return this.count;
      },
    };
    bus.registerPlugin(inp.event, state);
    return await bus.emitAsync(inp.event, { delta: inp.delta });
  }
  if (action === 'emit_delayed_async') {
    const bus = new mod.EventDispatcher();
    for (const item of inp.items) {
      bus.registerPlugin(inp.event, {
        priority: item.priority,
        handle(payload) {
          return new Promise((resolve) => {
            setTimeout(() => resolve(item.label + ':' + payload.id), item.delayMs);
          });
        },
      });
    }
    return await bus.emitAsync(inp.event, { id: inp.id });
  }
  if (action === 'emit_proto_events') {
    const bus = new mod.EventDispatcher();
    const out = {};
    for (const ev of inp.events) {
      bus.registerPlugin(ev, {
        priority: 1,
        handle(payload) {
          return ev + ':' + payload.v;
        },
      });
      out[ev] = await bus.emitAsync(ev, { v: inp.v });
    }
    return out;
  }
  throw new Error('Unknown action: ' + action);
}

const iface = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const queue = [];
let processing = false;

async function drain() {
  if (processing) return;
  processing = true;
  while (queue.length > 0) {
    const trimmed = queue.shift();
    let reqId = '';
    try {
      const req = JSON.parse(trimmed);
      if (typeof req.id === 'string') reqId = req.id;
      const value = await dispatch(req.action, req.input || {});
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
  }
  processing = false;
}

iface.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  queue.push(trimmed);
  void drain();
});
`;

const JAVA_SPEC_WORKER = `import java.io.*;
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

  private static int extractInt(String json, String key, int fallback) {
    Pattern p = Pattern.compile("\\"" + Pattern.quote(key) + "\\"\\\\s*:\\\\s*(-?\\\\d+)");
    Matcher m = p.matcher(json);
    return m.find() ? Integer.parseInt(m.group(1)) : fallback;
  }

  private static String toJsonStringList(List<String> list) {
    StringBuilder sb = new StringBuilder("[");
    for (int i = 0; i < list.size(); i++) {
      if (i > 0) sb.append(",");
      sb.append("\\"").append(esc(list.get(i))).append("\\"");
    }
    sb.append("]");
    return sb.toString();
  }

  private static List<String> splitJsonObjects(String json, String arrayKey) {
    List<String> objs = new ArrayList<>();
    int kp = json.indexOf("\\"" + arrayKey + "\\"");
    if (kp < 0) return objs;
    int a1 = json.indexOf('[', kp);
    int a2 = a1 >= 0 ? json.indexOf(']', a1) : -1;
    if (a1 < 0 || a2 < 0) return objs;
    int pos = a1 + 1;
    while (pos < a2) {
      int o1 = json.indexOf('{', pos);
      if (o1 < 0 || o1 >= a2) break;
      int o2 = json.indexOf('}', o1);
      if (o2 < 0 || o2 > a2) break;
      objs.add(json.substring(o1, o2 + 1));
      pos = o2 + 1;
    }
    return objs;
  }

  private static List<InventoryLedger.Batch> parseBatches(String json) {
    List<InventoryLedger.Batch> out = new ArrayList<>();
    for (String obj : splitJsonObjects(json, "batches")) {
      out.add(new InventoryLedger.Batch(extractString(obj, "id", ""), extractInt(obj, "priority", 0)));
    }
    return out;
  }

  private static String dispatch(String action, String req) {
    InventoryLedger ledger = new InventoryLedger();
    switch (action) {
      case "matches_quantity": {
        int aVal = extractInt(req, "a", 0);
        int bVal = extractInt(req, "b", 0);
        Integer a = Integer.valueOf(aVal);
        Integer b = Integer.valueOf(bVal);
        return String.valueOf(ledger.matchesQuantity(a, b));
      }
      case "sort_batches": {
        List<InventoryLedger.Batch> sorted = ledger.sortBatchesByPriority(parseBatches(req));
        List<String> ids = new ArrayList<>();
        for (InventoryLedger.Batch b : sorted) ids.add(b.id);
        return toJsonStringList(ids);
      }
      case "add_tags": {
        String sku = extractString(req, "sku", "SKU1");
        Matcher m = Pattern.compile("\\\\\\"tags\\\\\\"\\\\s*:\\\\s*\\\\[(.*?)\\\\]").matcher(req);
        if (m.find()) {
          Matcher sm = Pattern.compile("\\"([^\\"]*)\\"").matcher(m.group(1));
          while (sm.find()) {
            ledger.addTag(sku, sm.group(1));
          }
        }
        return toJsonStringList(ledger.getTags(sku));
      }
      case "stock_new_key": {
        String wh = extractString(req, "wh", "W1");
        String sku = extractString(req, "sku", "A1");
        int qty = extractInt(req, "qty", 0);
        ledger.setStock(new InventoryLedger.SkuKey(wh, sku), qty);
        return String.valueOf(ledger.getStock(new InventoryLedger.SkuKey(wh, sku)));
      }
      case "prune_zero_stock": {
        for (String obj : splitJsonObjects(req, "entries")) {
          ledger.setStock(
            new InventoryLedger.SkuKey(extractString(obj, "wh", ""), extractString(obj, "sku", "")),
            extractInt(obj, "qty", 0)
          );
        }
        int removed = ledger.pruneZeroStock();
        int remaining = ledger.totalTrackedSkus();
        return "{\\"removed\\":" + removed + ",\\"remaining\\":" + remaining + "}";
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

const CPP_SPEC_WORKER = `#include "packet_ring.cpp"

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
      else if (c == '\\n') out += "\\\\n";
      else if (c == '\\r') continue;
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

  static std::vector<Packet> getPackets(const std::string& j) {
    std::vector<Packet> res;
    auto p = j.find("\\"packets\\"");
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
      res.push_back({static_cast<int>(getInt(obj, "streamId")), static_cast<int>(getInt(obj, "bytes")), false});
      pos = o2 + 1;
    }
    return res;
  }

  static std::string dispatch(const std::string& action, const std::string& line) {
    if (action == "excess_pair") {
      PacketRing ring;
      for (const auto& pkt : getPackets(line)) ring.push(pkt);
      bool a = ring.hasExcessPackets(static_cast<std::size_t>(getInt(line, "m1")));
      bool b = ring.hasExcessPackets(static_cast<std::size_t>(getInt(line, "m2")));
      return std::string("{\\"first\\":") + (a ? "true" : "false") + ",\\"second\\":" + (b ? "true" : "false") + "}";
    }
    if (action == "excess_single") {
      PacketRing ring;
      for (const auto& pkt : getPackets(line)) ring.push(pkt);
      bool ok = ring.hasExcessPackets(static_cast<std::size_t>(getInt(line, "minReq")));
      return ok ? "true" : "false";
    }
    if (action == "projected_bandwidth") {
      PacketRing ring;
      long long bw = ring.projectedBandwidth(static_cast<int>(getInt(line, "pps")), static_cast<int>(getInt(line, "mtu")));
      return std::to_string(bw);
    }
    if (action == "drop_below_size") {
      PacketRing ring;
      for (const auto& pkt : getPackets(line)) ring.push(pkt);
      ring.dropBelowSize(static_cast<int>(getInt(line, "minBytes")));
      return std::to_string(ring.size());
    }
    if (action == "mark_priority") {
      PacketRing ring;
      for (const auto& pkt : getPackets(line)) ring.push(pkt);
      ring.markStreamPriority(static_cast<int>(getInt(line, "streamId")));
      return std::to_string(ring.countPriorityPackets());
    }
    if (action == "stream_bytes_miss") {
      PacketRing ring;
      for (const auto& pkt : getPackets(line)) ring.push(pkt);
      int b = ring.getStreamBytes(static_cast<int>(getInt(line, "missingStream")));
      return "{\\"bytes\\":" + std::to_string(b) + ",\\"streams\\":" + std::to_string(ring.activeStreamCount()) + "}";
    }
    if (action == "combined_integrity") {
      PacketRing ring;
      for (const auto& pkt : getPackets(line)) ring.push(pkt);
      int missingBytes = ring.getStreamBytes(static_cast<int>(getInt(line, "missingStream")));
      ring.dropBelowSize(static_cast<int>(getInt(line, "minBytes")));
      ring.markStreamPriority(static_cast<int>(getInt(line, "priorityStream")));
      bool excess = ring.hasExcessPackets(static_cast<std::size_t>(getInt(line, "minReq")));
      return "{\\"missing\\":" + std::to_string(missingBytes) +
             ",\\"size\\":" + std::to_string(ring.size()) +
             ",\\"prio\\":" + std::to_string(ring.countPriorityPackets()) +
             ",\\"streams\\":" + std::to_string(ring.activeStreamCount()) +
             ",\\"excess\\":" + (excess ? "true" : "false") + "}";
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

const RAW_SPECIALIZED: RawSpecializedProblem[] = [
  {
    taskId: 'debug-py-spec-pipeline-01',
    title: 'Task Pipeline & Tenant Config Merger',
    description:
      'Fix the Python workflow runner in pipeline_runner.py so separate TaskPipeline instances isolate their hook lists, tenant config merges never mutate the base template, stage transforms bind each factor cleanly, record summaries work in a single pass, and cache pruning deletes expired entries safely.',
    difficulty: 'MEDIUM',
    language: 'python',
    basePoints: 150,
    timeLimitSec: 4,
    memoryLimitMb: 128,
    tags: ['python', 'closures', 'generators', 'deep-copy'],
    filename: 'pipeline_runner.py',
    workerFilename: '__cdx_worker.py',
    workerTemplate: PY_SPEC_WORKER,
    baselinePassed: 2,
    bugCount: 5,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: single_pipeline_with_hooks -> ["auth", "audit", "metrics"]
[FAIL] Case 2: summarize_positive_records_basic -> Expected {"count":2,"total":35}, got {"count":2,"total":0}
[FAIL] Case 3: prune_expired_removes_stale -> RuntimeError: dictionary changed size during iteration`,
    symptoms: [
      'Creating two TaskPipeline() instances without arguments causes hooks added to one to appear in the other',
      'Per-tenant nested overrides (headers/retry) leak into and mutate the shared base_config',
      'build_stage_transforms applies the final factor to every stage instead of each stage factor',
      'summarize_positive_records counts valid rows properly but reports total as 0',
      'prune_expired_entries raises RuntimeError when deleting expired cache entries',
    ],
    buggyCode: `"""
pipeline_runner.py - Python task pipeline, tenant config merger, and cache pruner.
Fix all defects while preserving class names and function signatures.
"""

from typing import Any, Callable, Dict, List


class TaskPipeline:
    """Tracks ordered lifecycle hooks for an isolated workflow pipeline."""

    def __init__(self, hooks: List[str] = []) -> None:
        self._hooks = hooks

    def add_hook(self, name: str) -> None:
        if name and name.strip():
            self._hooks.append(name.strip())

    def get_hooks(self) -> List[str]:
        return list(self._hooks)


def merge_tenant_config(base_config: Dict[str, Any], overrides: Dict[str, Any]) -> Dict[str, Any]:
    """
    Return a merged config combining base_config with tenant overrides.
    Must NOT mutate base_config, including nested dictionaries (e.g. headers, retry).
    """
    merged = base_config.copy()
    for key, val in overrides.items():
        if isinstance(val, dict) and isinstance(merged.get(key), dict):
            merged[key].update(val)
        else:
            merged[key] = val
    return merged


def build_stage_transforms(factors: List[int]) -> List[Callable[[int], int]]:
    """
    Return one multiplier function f(x) -> x * factor for each factor in factors.
    Each returned function must retain its own factor from the list.
    """
    transforms: List[Callable[[int], int]] = []
    for factor in factors:
        transforms.append(lambda x: x * factor)
    return transforms


def summarize_positive_records(records: List[Dict[str, Any]]) -> Dict[str, int]:
    """
    Filter records with positive integer amount and return { "count": N, "total": S }.
    """
    valid = (rec for rec in records if int(rec.get("amount", 0)) > 0)
    count = sum(1 for _ in valid)
    total = sum(int(rec.get("amount", 0)) for rec in valid)
    return {"count": count, "total": total}


def prune_expired_entries(cache: Dict[str, int], now_ts: int) -> Dict[str, int]:
    """
    Remove all cache keys whose expiration timestamp is <= now_ts and return cache.
    """
    for key, expires_at in cache.items():
        if expires_at <= now_ts:
            del cache[key]
    return cache
`,
    publicExamples: [
      {
        index: 1,
        name: 'single_pipeline_with_hooks',
        input: `p = TaskPipeline(["auth", "audit"])\np.add_hook("metrics")\np.get_hooks()`,
        expected: '["auth","audit","metrics"]',
      },
      {
        index: 2,
        name: 'summarize_positive_records_basic',
        input: `summarize_positive_records([\n  {"amount": 10},\n  {"amount": -5},\n  {"amount": 25},\n])`,
        expected: '{"count":2,"total":35}',
      },
      {
        index: 3,
        name: 'prune_expired_removes_stale',
        input: `prune_expired_entries({"a": 100, "b": 500}, 200)`,
        expected: '{"b":500}',
      },
    ],
    cases: [
      {
        index: 1,
        name: 'single_pipeline_with_hooks',
        isPublic: true,
        action: 'single_pipeline_hooks',
        input: { initial: ['auth', 'audit'], add: ['metrics'] },
        expected: ['auth', 'audit', 'metrics'],
      },
      {
        index: 2,
        name: 'summarize_positive_records_basic',
        isPublic: true,
        action: 'summarize_positive_records',
        input: { records: [{ amount: 10 }, { amount: -5 }, { amount: 25 }] },
        expected: { count: 2, total: 35 },
      },
      {
        index: 3,
        name: 'prune_expired_removes_stale',
        isPublic: true,
        action: 'prune_expired_entries',
        input: { cache: { a: 100, b: 500 }, nowTs: 200 },
        expected: { b: 500 },
      },
      {
        index: 4,
        name: 'independent_default_pipelines',
        isPublic: false,
        action: 'independent_pipelines',
        input: { add1: ['trace', 'billing'] },
        expected: { p1: ['trace', 'billing'], p2: [] },
      },
      {
        index: 5,
        name: 'merge_tenant_config_isolates_nested',
        isPublic: false,
        action: 'merge_tenant_config',
        input: {
          base: { timeout: 5, headers: { 'x-app': 'core' } },
          overrides: { headers: { 'x-tier': 'pro' } },
        },
        expected: {
          base: { timeout: 5, headers: { 'x-app': 'core' } },
          merged: { timeout: 5, headers: { 'x-app': 'core', 'x-tier': 'pro' } },
        },
      },
      {
        index: 6,
        name: 'build_stage_transforms_binds_each_factor',
        isPublic: false,
        action: 'build_stage_transforms',
        input: { factors: [2, 5, 10], x: 3 },
        expected: [6, 15, 30],
      },
      {
        index: 7,
        name: 'build_stage_transforms_single_factor',
        isPublic: false,
        action: 'build_stage_transforms',
        input: { factors: [4], x: 5 },
        expected: [20],
      },
      {
        index: 8,
        name: 'prune_expired_boundary_and_multiple',
        isPublic: false,
        action: 'prune_expired_entries',
        input: { cache: { a: 200, b: 201, c: 50, d: 199 }, nowTs: 200 },
        expected: { b: 201 },
      },
    ],
  },
  {
    taskId: 'debug-js-spec-event-bus-01',
    title: 'Async Event Bus & Middleware Dispatcher',
    description:
      'Fix the JavaScript event dispatcher in event_dispatcher.js so zero-valued config options are preserved, priority rankings sort numerically instead of lexicographically, stateful plugin methods retain their this context, async listeners settle before emitAsync returns, and prototype property names (e.g. toString, constructor) never collide with event buckets.',
    difficulty: 'MEDIUM',
    language: 'javascript',
    basePoints: 150,
    timeLimitSec: 4,
    memoryLimitMb: 128,
    tags: ['javascript', 'async-await', 'this-binding', 'prototype'],
    filename: 'event_dispatcher.js',
    workerFilename: '__cdx_worker.js',
    workerTemplate: JS_SPEC_WORKER,
    baselinePassed: 2,
    bugCount: 5,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: normalizeOptions_uses_defaults
[PASS] Case 2: rankPriorities_single_digits
[FAIL] Case 3: emitAsync_dispatches_stateful_plugin -> TypeError: Cannot read properties of undefined (reading 'count')`,
    symptoms: [
      'Explicit zero values (retries: 0, timeoutMs: 0) are replaced with fallback defaults',
      'rankPriorities misorders multi-digit numbers (e.g. placing 2 above 10)',
      'Stateful plugin methods lose their `this` binding when dispatched',
      'emitAsync returns early before async Promise-returning listeners resolve',
      'Events named "toString" or "constructor" collide with Object.prototype properties',
    ],
    buggyCode: `'use strict';

/**
 * event_dispatcher.js - Async event bus and middleware priority dispatcher.
 * Fix all defects without changing exported names.
 */

/**
 * Normalize dispatcher options:
 * - retries defaults to 3 only when undefined or null (0 must be kept)
 * - timeoutMs defaults to 5000 only when undefined or null (0 must be kept)
 */
function normalizeOptions(opts = {}) {
  const safe = opts || {};
  return {
    retries: safe.retries || 3,
    timeoutMs: safe.timeoutMs || 5000,
  };
}

/**
 * Sort numeric priorities in descending order without mutating the input array.
 */
function rankPriorities(list) {
  return [...list].sort().reverse();
}

class EventDispatcher {
  constructor() {
    this.listeners = {};
  }

  /**
   * Register a plugin { priority, handle(payload) } for eventName.
   * Must safely handle arbitrary event names (including "toString", "constructor")
   * and preserve the plugin object's this context when handle() runs.
   */
  registerPlugin(eventName, plugin) {
    if (!this.listeners[eventName]) {
      this.listeners[eventName] = [];
    }
    this.listeners[eventName].push({
      priority: plugin.priority ?? 0,
      fn: plugin.handle,
    });
  }

  /**
   * Dispatch payload sequentially to listeners ordered by highest priority first,
   * awaiting Promise-returning handlers and returning their collected results.
   */
  async emitAsync(eventName, payload) {
    const bucket = this.listeners[eventName] || [];
    const ordered = [...bucket].sort((a, b) => b.priority - a.priority);
    const results = [];
    ordered.forEach(async (entry) => {
      const value = await entry.fn(payload);
      results.push(value);
    });
    return results;
  }
}

module.exports = {
  normalizeOptions,
  rankPriorities,
  EventDispatcher,
};
`,
    publicExamples: [
      {
        index: 1,
        name: 'normalizeOptions_uses_defaults',
        input: `normalizeOptions({})`,
        expected: '{"retries":3,"timeoutMs":5000}',
      },
      {
        index: 2,
        name: 'rankPriorities_single_digits',
        input: `rankPriorities([1, 3, 2])`,
        expected: '[3,2,1]',
      },
      {
        index: 3,
        name: 'emitAsync_dispatches_stateful_plugin',
        input: `const bus = new EventDispatcher();\nconst plugin = { count: 10, priority: 1, handle(p) { this.count += p.delta; return this.count; } };\nbus.registerPlugin("metric", plugin);\nawait bus.emitAsync("metric", { delta: 5 })`,
        expected: '[15]',
      },
    ],
    cases: [
      {
        index: 1,
        name: 'normalizeOptions_uses_defaults',
        isPublic: true,
        action: 'normalize_options',
        input: { opts: {} },
        expected: { retries: 3, timeoutMs: 5000 },
      },
      {
        index: 2,
        name: 'rankPriorities_single_digits',
        isPublic: true,
        action: 'rank_priorities',
        input: { priorities: [1, 3, 2] },
        expected: [3, 2, 1],
      },
      {
        index: 3,
        name: 'emitAsync_dispatches_stateful_plugin',
        isPublic: true,
        action: 'emit_stateful_plugin',
        input: { event: 'metric', start: 10, delta: 5 },
        expected: [15],
      },
      {
        index: 4,
        name: 'normalizeOptions_preserves_zero',
        isPublic: false,
        action: 'normalize_options',
        input: { opts: { retries: 0, timeoutMs: 0 } },
        expected: { retries: 0, timeoutMs: 0 },
      },
      {
        index: 5,
        name: 'rankPriorities_multi_digit',
        isPublic: false,
        action: 'rank_priorities',
        input: { priorities: [2, 10, 1, 20] },
        expected: [20, 10, 2, 1],
      },
      {
        index: 6,
        name: 'emitAsync_awaits_delayed_listeners',
        isPublic: false,
        action: 'emit_delayed_async',
        input: {
          event: 'order',
          id: '42',
          items: [
            { priority: 2, label: 'low', delayMs: 5 },
            { priority: 10, label: 'high', delayMs: 20 },
          ],
        },
        expected: ['high:42', 'low:42'],
      },
      {
        index: 7,
        name: 'emitAsync_handles_prototype_event_names',
        isPublic: false,
        action: 'emit_proto_events',
        input: { events: ['toString', 'constructor'], v: 'ok' },
        expected: { toString: ['toString:ok'], constructor: ['constructor:ok'] },
      },
      {
        index: 8,
        name: 'rankPriorities_mixed_negative_and_tens',
        isPublic: false,
        action: 'rank_priorities',
        input: { priorities: [-5, 100, 9, 20] },
        expected: [100, 20, 9, -5],
      },
    ],
  },
  {
    taskId: 'debug-java-spec-inventory-01',
    title: 'Batch Inventory & Allocation Ledger',
    description:
      'Fix the Java inventory ledger in InventoryLedger.java so boxed Integer comparisons work outside the -128..127 cache range, SkuKey hash lookups succeed across separate instances, pruning zero-stock SKUs does not throw ConcurrentModificationException, priority sorting never overflows int, and SKU tag lists remain mutable.',
    difficulty: 'MEDIUM',
    language: 'java',
    basePoints: 150,
    timeLimitSec: 5,
    memoryLimitMb: 256,
    tags: ['java', 'collections', 'hashcode', 'comparator'],
    filename: 'InventoryLedger.java',
    workerFilename: 'DebugWorker.java',
    workerTemplate: JAVA_SPEC_WORKER,
    baselinePassed: 2,
    bugCount: 5,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: matchesQuantity_small_cached -> true
[PASS] Case 2: sortBatches_small_values -> ["B2","B3","B1"]
[FAIL] Case 3: addTag_appends_tag_to_sku -> java.lang.UnsupportedOperationException`,
    symptoms: [
      'matchesQuantity passes for small values (<= 127) but returns false for equal larger Integer values (>= 128)',
      'getStock returns 0 when looking up with a newly constructed SkuKey having the same warehouse and sku',
      'pruneZeroStock crashes with ConcurrentModificationException when removing zero-stock entries',
      'sortBatchesByPriority orders batches incorrectly on extreme Integer.MIN_VALUE / Integer.MAX_VALUE priorities',
      'addTag crashes with UnsupportedOperationException on the first tag added to a SKU',
    ],
    buggyCode: `import java.util.*;

/**
 * InventoryLedger.java - Warehouse SKU stock, priority batching, and tag ledger.
 * Keep class names and public method signatures unchanged. Do not add main().
 */
public class InventoryLedger {

    public static final class SkuKey {
        public final String warehouse;
        public final String sku;

        public SkuKey(String warehouse, String sku) {
            this.warehouse = warehouse;
            this.sku = sku;
        }

        @Override
        public boolean equals(Object o) {
            if (this == o) return true;
            if (!(o instanceof SkuKey)) return false;
            SkuKey other = (SkuKey) o;
            return Objects.equals(warehouse, other.warehouse) && Objects.equals(sku, other.sku);
        }
    }

    public static class Batch {
        public final String id;
        public final int priority;

        public Batch(String id, int priority) {
            this.id = id;
            this.priority = priority;
        }
    }

    private final Map<SkuKey, Integer> stock = new HashMap<>();
    private final Map<String, List<String>> skuTags = new HashMap<>();

    /**
     * Compare two nullable boxed Integer quantities for numeric equality.
     */
    public boolean matchesQuantity(Integer a, Integer b) {
        return a == b;
    }

    public void setStock(SkuKey key, int qty) {
        stock.put(key, qty);
    }

    public int getStock(SkuKey key) {
        return stock.getOrDefault(key, 0);
    }

    public int totalTrackedSkus() {
        return stock.size();
    }

    /**
     * Remove all entries with quantity <= 0 and return how many were removed.
     */
    public int pruneZeroStock() {
        int removed = 0;
        for (SkuKey key : stock.keySet()) {
            Integer qty = stock.get(key);
            if (qty != null && qty <= 0) {
                stock.remove(key);
                removed++;
            }
        }
        return removed;
    }

    /**
     * Return a new list of batches ordered by lowest priority integer first.
     */
    public List<Batch> sortBatchesByPriority(List<Batch> batches) {
        List<Batch> sorted = new ArrayList<>(batches);
        sorted.sort((a, b) -> a.priority - b.priority);
        return sorted;
    }

    /**
     * Append a tag to the SKU's mutable tag list and return the updated list.
     */
    public List<String> addTag(String sku, String tag) {
        List<String> tags = skuTags.computeIfAbsent(sku, k -> List.of());
        tags.add(tag);
        return tags;
    }

    public List<String> getTags(String sku) {
        return skuTags.getOrDefault(sku, Collections.emptyList());
    }
}
`,
    publicExamples: [
      {
        index: 1,
        name: 'matchesQuantity_small_cached',
        input: `InventoryLedger ledger = new InventoryLedger();\nledger.matchesQuantity(50, 50)`,
        expected: 'true',
      },
      {
        index: 2,
        name: 'sortBatches_small_values',
        input: `ledger.sortBatchesByPriority(List.of(\n  new Batch("B1", 30),\n  new Batch("B2", 10),\n  new Batch("B3", 20)\n))`,
        expected: '["B2","B3","B1"]',
      },
      {
        index: 3,
        name: 'addTag_appends_tag_to_sku',
        input: `InventoryLedger ledger = new InventoryLedger();\nledger.addTag("SKU1", "fragile");\nledger.getTags("SKU1")`,
        expected: '["fragile"]',
      },
    ],
    cases: [
      {
        index: 1,
        name: 'matchesQuantity_small_cached',
        isPublic: true,
        action: 'matches_quantity',
        input: { a: 50, b: 50 },
        expected: true,
      },
      {
        index: 2,
        name: 'sortBatches_small_values',
        isPublic: true,
        action: 'sort_batches',
        input: {
          batches: [
            { id: 'B1', priority: 30 },
            { id: 'B2', priority: 10 },
            { id: 'B3', priority: 20 },
          ],
        },
        expected: ['B2', 'B3', 'B1'],
      },
      {
        index: 3,
        name: 'addTag_appends_tag_to_sku',
        isPublic: true,
        action: 'add_tags',
        input: { sku: 'SKU1', tags: ['fragile'] },
        expected: ['fragile'],
      },
      {
        index: 4,
        name: 'matchesQuantity_outside_integer_cache',
        isPublic: false,
        action: 'matches_quantity',
        input: { a: 500, b: 500 },
        expected: true,
      },
      {
        index: 5,
        name: 'getStock_with_distinct_sku_key_instance',
        isPublic: false,
        action: 'stock_new_key',
        input: { wh: 'W1', sku: 'A1', qty: 40 },
        expected: 40,
      },
      {
        index: 6,
        name: 'pruneZeroStock_safely_removes_multiple',
        isPublic: false,
        action: 'prune_zero_stock',
        input: {
          entries: [
            { wh: 'W1', sku: 'A1', qty: 0 },
            { wh: 'W1', sku: 'B2', qty: 10 },
            { wh: 'W2', sku: 'C3', qty: -1 },
          ],
        },
        expected: { removed: 2, remaining: 1 },
      },
      {
        index: 7,
        name: 'sortBatches_extreme_int_boundaries',
        isPublic: false,
        action: 'sort_batches',
        input: {
          batches: [
            { id: 'HIGH', priority: 2147483647 },
            { id: 'LOW', priority: -10 },
          ],
        },
        expected: ['LOW', 'HIGH'],
      },
      {
        index: 8,
        name: 'addTag_multiple_tags_preserved',
        isPublic: false,
        action: 'add_tags',
        input: { sku: 'SKU9', tags: ['cold', 'urgent', 'priority'] },
        expected: ['cold', 'urgent', 'priority'],
      },
    ],
  },
  {
    taskId: 'debug-cpp-spec-packet-ring-01',
    title: 'Packet Ring Buffer & Frame Index',
    description:
      'Fix the C++17 packet ring analyzer in packet_ring.cpp so excess-packet checks avoid unsigned size_t underflow, dropBelowSize actually shrinks the vector via erase-remove, stream priority updates mutate stored packets in place, missing-stream lookups never insert phantom map entries, and projected bandwidth avoids 32-bit signed int overflow.',
    difficulty: 'HARD',
    language: 'cpp',
    basePoints: 200,
    timeLimitSec: 3,
    memoryLimitMb: 128,
    tags: ['cpp', 'stl', 'unsigned-underflow', 'overflow'],
    filename: 'packet_ring.cpp',
    workerFilename: '__cdx_worker.cpp',
    workerTemplate: CPP_SPEC_WORKER,
    baselinePassed: 2,
    bugCount: 5,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: hasExcessPackets_when_larger -> {"first":true,"second":false}
[PASS] Case 2: projectedBandwidth_within_int32 -> 1500000
[FAIL] Case 3: dropBelowSize_shrinks_buffer -> Expected 2, got 4`,
    symptoms: [
      'hasExcessPackets returns true when the buffer holds fewer packets than minRequired',
      'dropBelowSize leaves packets_.size() unchanged after filtering',
      'markStreamPriority fails to mark stored packets as priority',
      'Reading an unknown stream via getStreamBytes increases activeStreamCount()',
      'projectedBandwidth overflows to negative values when packetsPerSec * mtuBytes exceeds 2^31 - 1',
    ],
    buggyCode: `/**
 * packet_ring.cpp - C++17 packet buffer & stream byte index.
 * Keep struct/class names and public method signatures unchanged. Do not define main().
 */

#include <algorithm>
#include <cstddef>
#include <string>
#include <unordered_map>
#include <vector>

struct Packet {
    int streamId;
    int bytes;
    bool priority;
};

class PacketRing {
private:
    std::vector<Packet> packets_;
    std::unordered_map<int, int> streamBytes_;

public:
    void push(const Packet& pkt) {
        if (pkt.bytes < 0) {
            return;
        }
        packets_.push_back(pkt);
        streamBytes_[pkt.streamId] += pkt.bytes;
    }

    std::size_t size() const {
        return packets_.size();
    }

    /**
     * Return true iff strictly more than minRequired packets are buffered.
     */
    bool hasExcessPackets(std::size_t minRequired) const {
        return (packets_.size() - minRequired) > 0;
    }

    /**
     * Remove all packets smaller than minBytes from packets_.
     */
    void dropBelowSize(int minBytes) {
        std::remove_if(packets_.begin(), packets_.end(), [minBytes](const Packet& p) {
            return p.bytes < minBytes;
        });
    }

    /**
     * Mark every buffered packet belonging to streamId as priority = true.
     */
    void markStreamPriority(int streamId) {
        for (auto pkt : packets_) {
            if (pkt.streamId == streamId) {
                pkt.priority = true;
            }
        }
    }

    std::size_t countPriorityPackets() const {
        std::size_t count = 0;
        for (const auto& pkt : packets_) {
            if (pkt.priority) {
                count++;
            }
        }
        return count;
    }

    /**
     * Return cumulative pushed bytes for streamId (0 if never seen).
     * Must NOT create a new entry in streamBytes_ for unseen streams.
     */
    int getStreamBytes(int streamId) {
        return streamBytes_[streamId];
    }

    std::size_t activeStreamCount() const {
        return streamBytes_.size();
    }

    /**
     * Compute packetsPerSec * mtuBytes using full 64-bit arithmetic.
     */
    long long projectedBandwidth(int packetsPerSec, int mtuBytes) const {
        long long total = packetsPerSec * mtuBytes;
        return total;
    }
};
`,
    publicExamples: [
      {
        index: 1,
        name: 'hasExcessPackets_when_larger',
        input: `PacketRing ring;\nring.push({1, 100, false});\nring.push({1, 200, false});\nring.hasExcessPackets(1)\nring.hasExcessPackets(2)`,
        expected: '{"first":true,"second":false}',
      },
      {
        index: 2,
        name: 'projectedBandwidth_within_int32',
        input: `PacketRing ring;\nring.projectedBandwidth(1000, 1500)`,
        expected: '1500000',
      },
      {
        index: 3,
        name: 'dropBelowSize_shrinks_buffer',
        input: `PacketRing ring;\nring.push({1, 64, false});\nring.push({1, 512, false});\nring.push({2, 32, false});\nring.push({2, 1024, false});\nring.dropBelowSize(100);\nring.size()`,
        expected: '2',
      },
    ],
    cases: [
      {
        index: 1,
        name: 'hasExcessPackets_when_larger',
        isPublic: true,
        action: 'excess_pair',
        input: {
          packets: [
            { streamId: 1, bytes: 100 },
            { streamId: 1, bytes: 200 },
          ],
          m1: 1,
          m2: 2,
        },
        expected: { first: true, second: false },
      },
      {
        index: 2,
        name: 'projectedBandwidth_within_int32',
        isPublic: true,
        action: 'projected_bandwidth',
        input: { pps: 1000, mtu: 1500 },
        expected: 1500000,
      },
      {
        index: 3,
        name: 'dropBelowSize_shrinks_buffer',
        isPublic: true,
        action: 'drop_below_size',
        input: {
          packets: [
            { streamId: 1, bytes: 64 },
            { streamId: 1, bytes: 512 },
            { streamId: 2, bytes: 32 },
            { streamId: 2, bytes: 1024 },
          ],
          minBytes: 100,
        },
        expected: 2,
      },
      {
        index: 4,
        name: 'hasExcessPackets_no_unsigned_underflow',
        isPublic: false,
        action: 'excess_single',
        input: { packets: [{ streamId: 1, bytes: 100 }], minReq: 5 },
        expected: false,
      },
      {
        index: 5,
        name: 'markStreamPriority_mutates_in_place',
        isPublic: false,
        action: 'mark_priority',
        input: {
          packets: [
            { streamId: 7, bytes: 200 },
            { streamId: 8, bytes: 300 },
            { streamId: 7, bytes: 400 },
          ],
          streamId: 7,
        },
        expected: 2,
      },
      {
        index: 6,
        name: 'getStreamBytes_no_phantom_insertion',
        isPublic: false,
        action: 'stream_bytes_miss',
        input: {
          packets: [{ streamId: 1, bytes: 128 }],
          missingStream: 999,
        },
        expected: { bytes: 0, streams: 1 },
      },
      {
        index: 7,
        name: 'projectedBandwidth_no_int32_overflow',
        isPublic: false,
        action: 'projected_bandwidth',
        input: { pps: 2000000, mtu: 1500 },
        expected: 3000000000,
      },
      {
        index: 8,
        name: 'combined_pipeline_integrity',
        isPublic: false,
        action: 'combined_integrity',
        input: {
          packets: [
            { streamId: 1, bytes: 50 },
            { streamId: 2, bytes: 300 },
            { streamId: 2, bytes: 400 },
          ],
          missingStream: 404,
          minBytes: 100,
          priorityStream: 2,
          minReq: 5,
        },
        expected: { missing: 0, size: 2, prio: 2, streams: 2, excess: false },
      },
    ],
  },
];

export const SPECIALIZED_PROBLEMS: DebugProblemSeed[] = RAW_SPECIALIZED.map((p) => ({
  taskId: p.taskId,
  title: p.title,
  description: p.description,
  difficulty: p.difficulty,
  basePoints: p.basePoints,
  tags: p.tags,
  cases: p.cases,
  variants: [
    {
      language: p.language,
      filename: p.filename,
      description: p.description,
      starterCode: p.buggyCode,
      workerFilename: p.workerFilename,
      workerCode: p.workerTemplate,
      errorLog: p.errorLog,
      symptoms: p.symptoms,
      publicExamples: p.publicExamples,
      baselinePassed: p.baselinePassed,
      bugCount: p.bugCount,
      timeLimitSec: p.timeLimitSec,
      memoryLimitMb: p.memoryLimitMb,
    },
  ],
}));
