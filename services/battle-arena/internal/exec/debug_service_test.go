package exec

import (
	"strings"
	"testing"
)

func TestRenderHarnessTemplateDoesNotLeakNonceIntoUserCode(t *testing.T) {
	template := "// harness begin\n{{USER_CODE}}\nprint(\"__CDX_{{NONCE}}__:done\")\n"
	userCode := `const cheat = "__C" + "DX_{{NONCE}}__:";`
	nonce := "deadbeef12345678"

	rendered := RenderHarnessTemplate(template, userCode, nonce)

	if strings.Contains(rendered, `"__C" + "DX_`+nonce) {
		t.Fatalf("nonce leaked into user code replacement: %s", rendered)
	}
	if !strings.Contains(rendered, `const cheat = "__C" + "DX_{{NONCE}}__:";`) {
		t.Fatalf("expected user literal {{NONCE}} to remain untouched, got: %s", rendered)
	}
	if !strings.Contains(rendered, `__CDX_`+nonce+`__:done`) {
		t.Fatalf("expected harness {{NONCE}} placeholder to be replaced cleanly")
	}
}
