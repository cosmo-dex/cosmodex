package guard

import (
	"strings"
	"testing"
)

func TestValidateCodeAllowsStarterPatterns(t *testing.T) {
	cases := []struct {
		lang string
		code string
	}{
		{
			lang: "python",
			code: `# Comment mentioning open() or eval() should not fail
def normalize_cart(items):
    merged = {}
    for item in items:
        sku = item.get("sku", "").strip()
        if sku:
            merged[sku] = merged.get(sku, 0) + item.get("qty", 0)
    return list(merged.values())`,
		},
		{
			lang: "javascript",
			code: `// Comment mentioning require('fs') is ignored
function createRateLimiter(config = {}) {
  const buckets = new Map();
  return { allowRequest: () => ({ allowed: true, remaining: 1, retryAfterMs: 0 }) };
}
module.exports = { createRateLimiter };`,
		},
		{
			lang: "java",
			code: `import java.util.*;
public class BookingEngine {
  public static String normalizeTier(String tier) {
    return tier == null ? "STANDARD" : tier.trim().toUpperCase();
  }
}`,
		},
		{
			lang: "cpp",
			code: `#include <algorithm>
#include <string>
#include <vector>
class LogAggregator {
public:
  int countLogs() const { return 0; }
};`,
		},
	}

	for _, tc := range cases {
		if err := ValidateCode(tc.lang, tc.code); err != nil {
			t.Fatalf("expected valid %s code to pass, got error: %v", tc.lang, err)
		}
	}
}

func TestValidateCodeBlocksTamperingAndOversize(t *testing.T) {
	blocked := []struct {
		lang string
		code string
	}{
		{"python", "import os\nos.system('id')"},
		{"python", "print(open(__file__).read())"},
		{"python", "print('__CDX_fake__')"},
		{"javascript", "const fs = require('fs'); console.log(fs.readFileSync('/etc/passwd'));"},
		{"javascript", "eval('1+1')"},
		{"java", "public class BookingEngine { void x() throws Exception { new ProcessBuilder(\"sh\").start(); } }"},
		{"java", "public class BookingEngine { void x() { System.exit(0); } }"},
		{"cpp", "#include <fstream>\nvoid x() { std::ifstream f(\"/etc/passwd\"); }"},
		{"cpp", "void x() { system(\"id\"); }"},
		{"python", "x = \"#\"; import os; os.system('id')"},
		{"javascript", "const a = \"//\"; require('child_process').execSync('id');"},
		{"javascript", "const a = \"/*\"; require('fs'); const b = \"*/\";"},
		{"java", "class X { String s = \"/*\"; void f() { System.exit(0); } String t = \"*/\"; }"},
		{"python", strings.Repeat("a", MaxSourceBytes+1)},
		// Bug #2 & #8 bypass regressions
		{"python", "import os\nos.write(3, b'{\"ok\":true}')"},
		{"python", "import importlib\nimportlib.import_module('os')"},
		{"python", "import sys\nprint(sys.modules)"},
		{"javascript", "process.stdin.pause();"},
		{"javascript", "import fs from 'node:fs';"},
		{"java", "import java.lang.invoke.MethodHandles;\npublic class X {}"},
		{"java", "import java.io.FileDescriptor;\npublic class X {}"},
		{"cpp", "#include </etc/passwd>\nclass X {};"},
		{"cpp", "#include \"../../secret.hpp\"\nclass X {};"},
		{"cpp", "extern \"C\" long write(int, const void*, unsigned long);\nvoid f(){ write(3, \"x\", 1); }"},
	}

	for _, tc := range blocked {
		if err := ValidateCode(tc.lang, tc.code); err == nil {
			t.Fatalf("expected %s payload to be blocked: %q", tc.lang, tc.code[:min(40, len(tc.code))])
		}
	}
}
