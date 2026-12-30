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

import log_aggregator as _mod


def _send(payload):
    _proto.write(json.dumps(payload) + "\\n")
    _proto.flush()


def _load_logs(agg, logs):
    for e in logs or []:
        agg.add_log({"service": e["s"], "status": e["st"], "latencyMs": e["l"]})


def _dispatch(action, inp):
    agg = _mod.LogAggregator()
    if action == "count_logs":
        _load_logs(agg, inp["logs"])
        return agg.count_logs()
    if action == "error_rate_pair":
        _load_logs(agg, inp["logs"])
        return {
            "rate": agg.error_rate_percent(inp["svc"]),
            "empty": agg.error_rate_percent(inp["missing"]),
        }
    if action == "error_rate_single":
        _load_logs(agg, inp["logs"])
        return agg.error_rate_percent(inp["svc"])
    if action == "top_slow":
        _load_logs(agg, inp["logs"])
        return [x["service"] for x in agg.top_slow_services(inp["k"])]
    if action == "total_latency_repeat":
        svc, n, lat = inp["svc"], inp["n"], inp["lat"]
        for _ in range(n):
            agg.add_log({"service": svc, "status": 200, "latencyMs": lat})
        return agg.total_latency_ms()
    if action == "p95_empty_and_seq":
        empty_agg = _mod.LogAggregator()
        for i in range(1, inp["n"] + 1):
            agg.add_log({"service": "svc", "status": 200, "latencyMs": i * inp["step"]})
        return {"empty": empty_agg.p95_latency_ms(), "p95": agg.p95_latency_ms()}
    if action == "p95_single_and_seq":
        single = _mod.LogAggregator()
        single.add_log({"service": "svc", "status": 200, "latencyMs": inp["singleVal"]})
        for i in range(1, inp["n"] + 1):
            agg.add_log({"service": "svc", "status": 200, "latencyMs": i})
        return {"single": single.p95_latency_ms(), "hundred": agg.p95_latency_ms()}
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
const mod = require('./log_aggregator.js');

function send(obj) {
  _writeSync(3, _jsonStringify(obj) + '\\n');
}

function loadLogs(agg, logs) {
  for (const e of logs || []) {
    agg.addLog({ service: e.s, status: e.st, latencyMs: e.l });
  }
}

function dispatch(action, inp) {
  const agg = new mod.LogAggregator();
  if (action === 'count_logs') {
    loadLogs(agg, inp.logs);
    return agg.countLogs();
  }
  if (action === 'error_rate_pair') {
    loadLogs(agg, inp.logs);
    return {
      rate: agg.errorRatePercent(inp.svc),
      empty: agg.errorRatePercent(inp.missing),
    };
  }
  if (action === 'error_rate_single') {
    loadLogs(agg, inp.logs);
    return agg.errorRatePercent(inp.svc);
  }
  if (action === 'top_slow') {
    loadLogs(agg, inp.logs);
    return agg.topSlowServices(inp.k).map((x) => x.service);
  }
  if (action === 'total_latency_repeat') {
    for (let i = 0; i < inp.n; i++) {
      agg.addLog({ service: inp.svc, status: 200, latencyMs: inp.lat });
    }
    return agg.totalLatencyMs();
  }
  if (action === 'p95_empty_and_seq') {
    const emptyAgg = new mod.LogAggregator();
    for (let i = 1; i <= inp.n; i++) {
      agg.addLog({ service: 'svc', status: 200, latencyMs: i * inp.step });
    }
    return { empty: emptyAgg.p95LatencyMs(), p95: agg.p95LatencyMs() };
  }
  if (action === 'p95_single_and_seq') {
    const single = new mod.LogAggregator();
    single.addLog({ service: 'svc', status: 200, latencyMs: inp.singleVal });
    for (let i = 1; i <= inp.n; i++) {
      agg.addLog({ service: 'svc', status: 200, latencyMs: i });
    }
    return { single: single.p95LatencyMs(), hundred: agg.p95LatencyMs() };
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

  private static int extractInt(String json, String key, int fallback) {
    Pattern p = Pattern.compile("\\"" + Pattern.quote(key) + "\\"\\\\s*:\\\\s*(-?\\\\d+)");
    Matcher m = p.matcher(json);
    return m.find() ? Integer.parseInt(m.group(1)) : fallback;
  }

  private static void loadLogs(LogAggregator agg, String json) {
    int k = json.indexOf("\\"logs\\"");
    if (k < 0) return;
    int a1 = json.indexOf('[', k);
    int a2 = json.indexOf(']', a1);
    if (a1 < 0 || a2 < 0) return;
    Matcher obj = Pattern.compile("\\\\{[^}]*\\\\}").matcher(json.substring(a1, a2 + 1));
    while (obj.find()) {
      String part = obj.group();
      agg.addLog(new LogAggregator.LogEntry(
        extractString(part, "s", ""),
        extractInt(part, "st", 200),
        extractInt(part, "l", 0)
      ));
    }
  }

  private static String dispatch(String action, String line) {
    LogAggregator agg = new LogAggregator();
    switch (action) {
      case "count_logs":
        loadLogs(agg, line);
        return String.valueOf(agg.countLogs());
      case "error_rate_pair":
        loadLogs(agg, line);
        return "{\\"rate\\":" + agg.errorRatePercent(extractString(line, "svc", ""))
          + ",\\"empty\\":" + agg.errorRatePercent(extractString(line, "missing", "")) + "}";
      case "error_rate_single":
        loadLogs(agg, line);
        return String.valueOf(agg.errorRatePercent(extractString(line, "svc", "")));
      case "top_slow": {
        loadLogs(agg, line);
        List<LogAggregator.ServiceLatency> top = agg.topSlowServices(extractInt(line, "k", 0));
        List<String> names = new ArrayList<>();
        for (LogAggregator.ServiceLatency s : top) names.add("\\"" + esc(s.service) + "\\"");
        return "[" + String.join(",", names) + "]";
      }
      case "total_latency_repeat": {
        String svc = extractString(line, "svc", "batch");
        int n = extractInt(line, "n", 0);
        int lat = extractInt(line, "lat", 0);
        for (int i = 0; i < n; i++) agg.addLog(new LogAggregator.LogEntry(svc, 200, lat));
        return String.valueOf(agg.totalLatencyMs());
      }
      case "p95_empty_and_seq": {
        LogAggregator emptyAgg = new LogAggregator();
        int n = extractInt(line, "n", 0);
        int step = extractInt(line, "step", 1);
        for (int i = 1; i <= n; i++) agg.addLog(new LogAggregator.LogEntry("svc", 200, i * step));
        return "{\\"empty\\":" + emptyAgg.p95LatencyMs() + ",\\"p95\\":" + agg.p95LatencyMs() + "}";
      }
      case "p95_single_and_seq": {
        LogAggregator single = new LogAggregator();
        single.addLog(new LogAggregator.LogEntry("svc", 200, extractInt(line, "singleVal", 0)));
        int n = extractInt(line, "n", 0);
        for (int i = 1; i <= n; i++) agg.addLog(new LogAggregator.LogEntry("svc", 200, i));
        return "{\\"single\\":" + single.p95LatencyMs() + ",\\"hundred\\":" + agg.p95LatencyMs() + "}";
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

export const LOG_AGGREGATOR_EXTRA_VARIANTS: DebugVariantSeed[] = [
  {
    language: 'python',
    filename: 'log_aggregator.py',
    description:
      'Fix LogAggregator in log_aggregator.py so error_rate_percent avoids floor division and negative empty sentinels, total_latency_ms avoids 32-bit masking overflow, p95_latency_ms follows the nearest-rank formula safely on empty and large inputs, and top_slow_services ranks slowest services descending.',
    workerFilename: '__cdx_worker.py',
    workerCode: PY_WORKER,
    timeLimitSec: 4,
    memoryLimitMb: 128,
    baselinePassed: 2,
    bugCount: 4,
    starterCode: `"""
log_aggregator.py - High-volume telemetry latency & error analyzer.
Keep class name LogAggregator and public method signatures unchanged.
"""

from typing import Dict, List, Any


class LogAggregator:
    def __init__(self) -> None:
        self._logs: List[Dict[str, Any]] = []

    def add_log(self, entry: Dict[str, Any]) -> None:
        """Record a telemetry log entry. Ignore negative latencyMs or empty service."""
        service = str(entry.get("service", ""))
        latency_ms = int(entry.get("latencyMs", -1))
        if not service or latency_ms < 0:
            return
        self._logs.append({
            "service": service,
            "status": int(entry.get("status", 0)),
            "latencyMs": latency_ms,
        })

    def count_logs(self) -> int:
        """Return total number of recorded valid logs."""
        return len(self._logs)

    def error_rate_percent(self, service: str) -> float:
        """
        Return 5xx (status >= 500) error percentage [0.0, 100.0] for a service.
        Must return 0.0 when no logs exist for that service.
        """
        total = 0
        errors = 0
        for entry in self._logs:
            if entry["service"] == service:
                total += 1
                if entry["status"] >= 500:
                    errors += 1

        if total == 0:
            return -1.0
        return float((errors // total) * 100)

    def total_latency_ms(self) -> int:
        """Return total latency sum across all valid logs in milliseconds (no 32-bit truncation)."""
        total = 0
        for entry in self._logs:
            total = (total + entry["latencyMs"]) & 0xFFFFFFFF
        if total >= 0x80000000:
            total -= 0x100000000
        return total

    def p95_latency_ms(self) -> int:
        """
        Return 95th percentile latency using 0-based nearest-rank index:
        idx = ((95 * N + 99) // 100) - 1. Returns 0 when no logs exist.
        """
        values = sorted(entry["latencyMs"] for entry in self._logs)
        if not values:
            return -1
        idx = int(0.95 * len(values))
        if idx >= len(values):
            idx = len(values) - 1
        return values[idx]

    def top_slow_services(self, k: int) -> List[Dict[str, Any]]:
        """
        Return top-k slowest services ordered by highest avgLatencyMs descending
        (tie-break by service name ascending). Clamp safely if k > service count.
        """
        stats: Dict[str, List[int]] = {}
        for entry in self._logs:
            svc = entry["service"]
            if svc not in stats:
                stats[svc] = [0, 0]
            stats[svc][0] += entry["latencyMs"]
            stats[svc][1] += 1

        ranked = [
            {"service": svc, "avgLatencyMs": total / count}
            for svc, (total, count) in stats.items()
        ]
        ranked.sort(key=lambda x: (x["avgLatencyMs"], x["service"]))
        return ranked[:k] if k < len(ranked) else ranked
`,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: addLog_ignores_negative_latency -> 1
[FAIL] Case 2: errorRatePercent_handles_fractional_and_empty -> Expected rate=25, empty=0; got rate=0, empty=-1
[FAIL] Case 3: topSlowServices_descending_and_k_bounded -> Expected ["slow", "mid"], got ["fast", "mid"]`,
    symptoms: [
      'error_rate_percent returns wrong empty sentinel (-1.0) and truncates decimal percentages',
      'total_latency_ms overflows past 32-bit signed range on large telemetry batches',
      'p95_latency_ms returns -1 on empty logs and shifts nearest-rank index off-by-one',
      'top_slow_services orders fastest services first instead of slowest first',
    ],
    publicExamples: [
      {
        index: 1,
        name: 'addLog_ignores_negative_latency',
        input: `agg = LogAggregator()\nagg.add_log({"service": "auth", "status": 200, "latencyMs": -5})\nagg.add_log({"service": "auth", "status": 200, "latencyMs": 15})\nagg.count_logs()`,
        expected: '1',
      },
      {
        index: 2,
        name: 'errorRatePercent_handles_fractional_and_empty',
        input: `agg = LogAggregator()\nagg.add_log({"service": "api", "status": 200, "latencyMs": 10})\nagg.add_log({"service": "api", "status": 502, "latencyMs": 20})\nagg.add_log({"service": "api", "status": 200, "latencyMs": 30})\nagg.add_log({"service": "api", "status": 200, "latencyMs": 40})\nagg.error_rate_percent("api")\nagg.error_rate_percent("missing")`,
        expected: '25.0\n0.0',
      },
      {
        index: 3,
        name: 'topSlowServices_descending_and_k_bounded',
        input: `agg = LogAggregator()\nagg.add_log({"service": "fast", "status": 200, "latencyMs": 10})\nagg.add_log({"service": "slow", "status": 200, "latencyMs": 300})\nagg.add_log({"service": "mid", "status": 200, "latencyMs": 100})\nagg.top_slow_services(2)`,
        expected: '["slow", "mid"]',
      },
    ],
  },
  {
    language: 'javascript',
    filename: 'log_aggregator.js',
    description:
      'Fix LogAggregator in log_aggregator.js so errorRatePercent avoids truncation and negative empty sentinels, totalLatencyMs preserves full precision without 32-bit bitwise truncation, p95LatencyMs follows the nearest-rank formula safely on empty and large inputs, and topSlowServices ranks slowest services descending.',
    workerFilename: '__cdx_worker.js',
    workerCode: JS_WORKER,
    timeLimitSec: 4,
    memoryLimitMb: 128,
    baselinePassed: 2,
    bugCount: 4,
    starterCode: `/**
 * log_aggregator.js - High-volume telemetry latency & error analyzer.
 * Keep class name LogAggregator and public method signatures unchanged.
 */

class LogAggregator {
  constructor() {
    this.logs = [];
  }

  /**
   * Record a telemetry log entry. Entries with negative latencyMs or empty service are ignored.
   */
  addLog(entry) {
    if (!entry || !entry.service || entry.latencyMs < 0) {
      return;
    }
    this.logs.push({
      service: String(entry.service),
      status: Number(entry.status || 0),
      latencyMs: Number(entry.latencyMs || 0),
    });
  }

  countLogs() {
    return this.logs.length;
  }

  /**
   * Return 5xx (status >= 500) error percentage [0.0, 100.0] for a service.
   * Must return 0.0 when no logs exist for that service.
   */
  errorRatePercent(service) {
    let total = 0;
    let errors = 0;
    for (const entry of this.logs) {
      if (entry.service === service) {
        total++;
        if (entry.status >= 500) {
          errors++;
        }
      }
    }

    if (total === 0) {
      return -1.0;
    }
    return Math.floor(errors / total) * 100;
  }

  /**
   * Return total latency sum across all valid logs in milliseconds (64-bit safe).
   */
  totalLatencyMs() {
    let total = 0;
    for (const entry of this.logs) {
      total = (total + entry.latencyMs) | 0;
    }
    return total;
  }

  /**
   * Return 95th percentile latency using 0-based nearest-rank index:
   * idx = Math.floor((95 * N + 99) / 100) - 1. Returns 0 when no logs exist.
   */
  p95LatencyMs() {
    const values = this.logs.map((entry) => entry.latencyMs);
    if (values.length === 0) {
      return -1;
    }
    values.sort((a, b) => a - b);

    let idx = Math.floor(0.95 * values.length);
    if (idx >= values.length) {
      idx = values.length - 1;
    }
    return values[idx];
  }

  /**
   * Return top-k slowest services ordered by highest avgLatencyMs descending
   * (tie-break by service name ascending). Clamp safely if k > service count.
   */
  topSlowServices(k) {
    const stats = new Map();
    for (const entry of this.logs) {
      const cur = stats.get(entry.service) || { sum: 0, count: 0 };
      cur.sum += entry.latencyMs;
      cur.count += 1;
      stats.set(entry.service, cur);
    }

    const ranked = Array.from(stats.entries()).map(([service, s]) => ({
      service,
      avgLatencyMs: s.sum / s.count,
    }));

    ranked.sort((a, b) => {
      if (a.avgLatencyMs !== b.avgLatencyMs) {
        return a.avgLatencyMs - b.avgLatencyMs;
      }
      return a.service.localeCompare(b.service);
    });

    return k < ranked.length ? ranked.slice(0, k) : ranked;
  }
}

module.exports = { LogAggregator };
`,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: addLog_ignores_negative_latency -> 1
[FAIL] Case 2: errorRatePercent_handles_fractional_and_empty -> Expected rate=25, empty=0; got rate=0, empty=-1
[FAIL] Case 3: topSlowServices_descending_and_k_bounded -> Expected ["slow", "mid"], got ["fast", "mid"]`,
    symptoms: [
      'errorRatePercent returns wrong empty sentinel (-1.0) and truncates decimal percentages',
      'totalLatencyMs overflows 32-bit int on large telemetry batches',
      'p95LatencyMs returns -1 on empty logs and shifts nearest-rank index off-by-one',
      'topSlowServices orders fastest services first instead of slowest first',
    ],
    publicExamples: [
      {
        index: 1,
        name: 'addLog_ignores_negative_latency',
        input: `const agg = new LogAggregator();\nagg.addLog({ service: "auth", status: 200, latencyMs: -5 });\nagg.addLog({ service: "auth", status: 200, latencyMs: 15 });\nagg.countLogs()`,
        expected: '1',
      },
      {
        index: 2,
        name: 'errorRatePercent_handles_fractional_and_empty',
        input: `const agg = new LogAggregator();\nagg.addLog({ service: "api", status: 200, latencyMs: 10 });\nagg.addLog({ service: "api", status: 502, latencyMs: 20 });\nagg.addLog({ service: "api", status: 200, latencyMs: 30 });\nagg.addLog({ service: "api", status: 200, latencyMs: 40 });\nagg.errorRatePercent("api")\nagg.errorRatePercent("missing")`,
        expected: '25.0\n0.0',
      },
      {
        index: 3,
        name: 'topSlowServices_descending_and_k_bounded',
        input: `const agg = new LogAggregator();\nagg.addLog({ service: "fast", status: 200, latencyMs: 10 });\nagg.addLog({ service: "slow", status: 200, latencyMs: 300 });\nagg.addLog({ service: "mid", status: 200, latencyMs: 100 });\nagg.topSlowServices(2)`,
        expected: '["slow", "mid"]',
      },
    ],
  },
  {
    language: 'java',
    filename: 'LogAggregator.java',
    description:
      'Fix LogAggregator in LogAggregator.java so errorRatePercent avoids integer division and negative empty sentinels, totalLatencyMs avoids 32-bit int overflow, p95LatencyMs follows the nearest-rank formula safely on empty and large inputs, and topSlowServices ranks slowest services descending.',
    workerFilename: 'DebugWorker.java',
    workerCode: JAVA_WORKER,
    timeLimitSec: 5,
    memoryLimitMb: 256,
    baselinePassed: 2,
    bugCount: 4,
    starterCode: `import java.util.*;

/**
 * LogAggregator.java - High-volume telemetry latency & error analyzer.
 * Keep class/inner class names and public method signatures unchanged.
 * Do not add a main() method inside LogAggregator.
 */
public class LogAggregator {

    public static class LogEntry {
        public final String service;
        public final int status;
        public final int latencyMs;

        public LogEntry(String service, int status, int latencyMs) {
            this.service = service;
            this.status = status;
            this.latencyMs = latencyMs;
        }
    }

    public static class ServiceLatency {
        public final String service;
        public final double avgLatencyMs;

        public ServiceLatency(String service, double avgLatencyMs) {
            this.service = service;
            this.avgLatencyMs = avgLatencyMs;
        }
    }

    private final List<LogEntry> logs = new ArrayList<>();

    /**
     * Record a telemetry log entry. Entries with negative latencyMs or empty service are ignored.
     */
    public void addLog(LogEntry entry) {
        if (entry == null || entry.service == null || entry.service.isEmpty() || entry.latencyMs < 0) {
            return;
        }
        logs.add(entry);
    }

    public int countLogs() {
        return logs.size();
    }

    /**
     * Return 5xx (status >= 500) error percentage [0.0, 100.0] for a service.
     * Must return 0.0 when no logs exist for that service.
     */
    public double errorRatePercent(String service) {
        int total = 0;
        int errors = 0;
        for (LogEntry entry : logs) {
            if (entry.service.equals(service)) {
                total++;
                if (entry.status >= 500) {
                    errors++;
                }
            }
        }

        if (total == 0) {
            return -1.0;
        }
        return (errors / total) * 100;
    }

    /**
     * Return total latency sum across all valid logs in milliseconds (64-bit safe).
     */
    public long totalLatencyMs() {
        int total = 0;
        for (LogEntry entry : logs) {
            total += entry.latencyMs;
        }
        return total;
    }

    /**
     * Return 95th percentile latency using 0-based nearest-rank index:
     * idx = ((95 * N + 99) / 100) - 1. Returns 0 when no logs exist.
     */
    public int p95LatencyMs() {
        List<Integer> values = new ArrayList<>(logs.size());
        for (LogEntry entry : logs) {
            values.add(entry.latencyMs);
        }
        if (values.isEmpty()) {
            return -1;
        }
        Collections.sort(values);

        int idx = (int) (0.95 * values.size());
        if (idx >= values.size()) {
            idx = values.size() - 1;
        }
        return values.get(idx);
    }

    /**
     * Return top-k slowest services ordered by highest avgLatencyMs descending
     * (tie-break by service name ascending). Clamp safely if k > service count.
     */
    public List<ServiceLatency> topSlowServices(int k) {
        Map<String, long[]> stats = new HashMap<>();
        for (LogEntry entry : logs) {
            long[] cur = stats.computeIfAbsent(entry.service, s -> new long[2]);
            cur[0] += entry.latencyMs;
            cur[1] += 1;
        }

        List<ServiceLatency> ranked = new ArrayList<>(stats.size());
        for (Map.Entry<String, long[]> e : stats.entrySet()) {
            double avg = (double) e.getValue()[0] / e.getValue()[1];
            ranked.add(new ServiceLatency(e.getKey(), avg));
        }

        ranked.sort((a, b) -> {
            int cmp = Double.compare(a.avgLatencyMs, b.avgLatencyMs);
            if (cmp != 0) return cmp;
            return a.service.compareTo(b.service);
        });

        if (k < ranked.size()) {
            return ranked.subList(0, k);
        }
        return ranked;
    }
}
`,
    errorLog: `Running public suite (3 tests)...
[PASS] Case 1: addLog_ignores_negative_latency -> 1
[FAIL] Case 2: errorRatePercent_handles_fractional_and_empty -> Expected rate=25, empty=0; got rate=0, empty=-1
[FAIL] Case 3: topSlowServices_descending_and_k_bounded -> Expected ["slow", "mid"], got ["fast", "mid"]`,
    symptoms: [
      'errorRatePercent returns wrong empty sentinel (-1.0) and truncates decimal percentages',
      'totalLatencyMs overflows 32-bit int on large telemetry batches',
      'p95LatencyMs returns -1 on empty logs and shifts nearest-rank index off-by-one',
      'topSlowServices orders fastest services first instead of slowest first',
    ],
    publicExamples: [
      {
        index: 1,
        name: 'addLog_ignores_negative_latency',
        input: `LogAggregator agg = new LogAggregator();\nagg.addLog(new LogEntry("auth", 200, -5));\nagg.addLog(new LogEntry("auth", 200, 15));\nagg.countLogs()`,
        expected: '1',
      },
      {
        index: 2,
        name: 'errorRatePercent_handles_fractional_and_empty',
        input: `LogAggregator agg = new LogAggregator();\nagg.addLog(new LogEntry("api", 200, 10));\nagg.addLog(new LogEntry("api", 502, 20));\nagg.addLog(new LogEntry("api", 200, 30));\nagg.addLog(new LogEntry("api", 200, 40));\nagg.errorRatePercent("api")\nagg.errorRatePercent("missing")`,
        expected: '25.0\n0.0',
      },
      {
        index: 3,
        name: 'topSlowServices_descending_and_k_bounded',
        input: `LogAggregator agg = new LogAggregator();\nagg.addLog(new LogEntry("fast", 200, 10));\nagg.addLog(new LogEntry("slow", 200, 300));\nagg.addLog(new LogEntry("mid", 200, 100));\nagg.topSlowServices(2)`,
        expected: '["slow", "mid"]',
      },
    ],
  },
];
