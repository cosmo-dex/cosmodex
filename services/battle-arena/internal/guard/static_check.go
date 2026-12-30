package guard

import (
	"fmt"
	"regexp"
	"strings"
)

const MaxSourceBytes = 65536 // 64 KB

type rule struct {
	re     *regexp.Regexp
	reason string
}

var commonBlocked = []rule{
	{regexp.MustCompile(`__CDX_`), "reserved internal marker token is not allowed"},
}

var langRules = map[string][]rule{
	"python": {
		{regexp.MustCompile(`\b(eval|exec|compile|__import__|open|input)\s*\(`), "restricted builtin function call"},
		{regexp.MustCompile(`\b(__file__|__builtins__|builtins)\b`), "accessing restricted Python internals is not allowed"},
		{regexp.MustCompile(`\bos\s*\.\s*(system|popen|fork|spawn|exec|remove|unlink|environ|listdir|scandir|walk|write|fdopen|dup|dup2|open|closerange|read)\b`), "restricted os call"},
		{regexp.MustCompile(`\b(subprocess|socket|ctypes|urllib|http\.client|multiprocessing|importlib|mmap)\b`), "restricted system/network module"},
		{regexp.MustCompile(`\bsys\s*\.\s*(_getframe|modules|stdin)\b`), "restricted sys internal access"},
		{regexp.MustCompile(`/proc/`), "restricted procfs path access"},
	},
	"javascript": {
		{regexp.MustCompile(`\b(eval|Function)\s*\(`), "dynamic code evaluation is not allowed"},
		{regexp.MustCompile(`\brequire\s*\(`), "require() is not allowed in debug submissions"},
		{regexp.MustCompile(`\brequire\s*\.\s*(cache|resolve|main)\b`), "require internals are not allowed"},
		{regexp.MustCompile(`\bimport\s*\(`), "dynamic import() is not allowed"},
		{regexp.MustCompile(`(?m)^\s*import\s+`), "ES module import statements are not allowed"},
		{regexp.MustCompile(`\b(child_process|node:child_process|node:fs|fs\.|net\.|dgram\.|http\.|https\.|getBuiltinModule)\b`), "restricted filesystem/process/network API"},
		{regexp.MustCompile(`\bprocess\s*\.\s*(exit|env|binding|dlopen|kill|mainModule|stdin|stdout|stderr)\b`), "restricted process API"},
		{regexp.MustCompile(`\bmodule\s*\.\s*(parent|children|require|constructor)\b`), "restricted module internals"},
		{regexp.MustCompile(`/proc/`), "restricted procfs path access"},
	},
	"java": {
		{regexp.MustCompile(`\bProcessBuilder\b`), "ProcessBuilder is not allowed"},
		{regexp.MustCompile(`Runtime\s*\.\s*getRuntime`), "Runtime.getRuntime is not allowed"},
		{regexp.MustCompile(`\b(FileReader|FileInputStream|FileOutputStream|RandomAccessFile|FileDescriptor|Scanner\s*\(\s*new\s+File)\b`), "restricted Java file/descriptor API"},
		{regexp.MustCompile(`\bjava\s*\.\s*(io\.File|nio\.file|net\.Socket|net\.ServerSocket|lang\.reflect|lang\.invoke)\b`), "restricted Java I/O/network/reflection API"},
		{regexp.MustCompile(`\b(MethodHandles|sun\.misc\.Unsafe)\b`), "restricted Java reflection/unsafe API"},
		{regexp.MustCompile(`\bSystem\s*\.\s*(exit|getenv|load|loadLibrary|setIn|setOut|setErr|console|inheritedChannel)\b`), "restricted System call"},
		{regexp.MustCompile(`\bClass\s*\.\s*forName\b`), "dynamic class loading is not allowed"},
		{regexp.MustCompile(`/proc/`), "restricted procfs path access"},
	},
	"cpp": {
		{regexp.MustCompile(`\b(system|popen|pclose|fopen|freopen|open|fdopen|dup|dup2|fork|vfork|execv|execl|execve|execvp|syscall|__syscall)\s*\(`), "restricted process/file syscall"},
		{regexp.MustCompile(`\bwrite\s*\(\s*[0-9]+`), "direct file descriptor write is not allowed"},
		{regexp.MustCompile(`(?m)#\s*include\s*[<"][^>\n"]*([/\\]|\.\.|:)[^>\n"]*[>"]`), "header include paths with directories or traversal are not allowed"},
		{regexp.MustCompile(`#\s*include\s*[<"]\s*(fstream|filesystem|fcntl\.h|unistd\.h|dlfcn\.h|syscall\.h|sys/[a-zA-Z0-9_./-]+|netinet/[a-zA-Z0-9_./-]+|arpa/[a-zA-Z0-9_./-]+)\s*[>"]`), "restricted system/file/network header"},
		{regexp.MustCompile(`\b(std\s*::\s*)?(ifstream|ofstream|fstream|filesystem)\b`), "restricted file stream API"},
		{regexp.MustCompile(`/proc/`), "restricted procfs path access"},
	},
}

// StripComments removes comments cleanly using a quote-aware scan so delimiters inside strings
// (e.g. "#", "//", "/*") cannot mask malicious code, while real comments do not trigger false positives.
func StripComments(language, code string) string {
	if language != "python" && language != "javascript" && language != "java" && language != "cpp" {
		return code
	}

	var b strings.Builder
	b.Grow(len(code))
	n := len(code)

	for i := 0; i < n; {
		ch := code[i]

		// Handle string literals cleanly so comment delimiters inside strings are preserved.
		if ch == '"' || ch == '\'' || (language == "javascript" && ch == '`') {
			quote := ch
			triple := language == "python" && i+2 < n && code[i+1] == quote && code[i+2] == quote
			if triple {
				b.WriteString(code[i : i+3])
				i += 3
				for i < n {
					if code[i] == '\\' && i+1 < n {
						b.WriteByte(code[i])
						b.WriteByte(code[i+1])
						i += 2
						continue
					}
					if i+2 < n && code[i] == quote && code[i+1] == quote && code[i+2] == quote {
						b.WriteString(code[i : i+3])
						i += 3
						break
					}
					b.WriteByte(code[i])
					i++
				}
				continue
			}

			b.WriteByte(ch)
			i++
			for i < n {
				if code[i] == '\\' && i+1 < n {
					b.WriteByte(code[i])
					b.WriteByte(code[i+1])
					i += 2
					continue
				}
				b.WriteByte(code[i])
				if code[i] == quote {
					i++
					break
				}
				if code[i] == '\n' && quote != '`' {
					i++
					break
				}
				i++
			}
			continue
		}

		// Strip comments when outside quoted literals.
		if language == "python" && ch == '#' {
			for i < n && code[i] != '\n' {
				i++
			}
			continue
		}

		if language != "python" && ch == '/' && i+1 < n {
			if code[i+1] == '/' {
				i += 2
				for i < n && code[i] != '\n' {
					i++
				}
				continue
			}
			if code[i+1] == '*' {
				i += 2
				for i+1 < n && !(code[i] == '*' && code[i+1] == '/') {
					if code[i] == '\n' {
						b.WriteByte('\n')
					}
					i++
				}
				if i+1 < n {
					i += 2
				} else {
					i = n
				}
				continue
			}
		}

		b.WriteByte(ch)
		i++
	}

	return b.String()
}

// ValidateCode enforces size limits and static anti-tamper rules before running inside the sandbox.
func ValidateCode(language, code string) error {
	if len(code) == 0 || strings.TrimSpace(code) == "" {
		return fmt.Errorf("source code cannot be empty")
	}
	if len(code) > MaxSourceBytes {
		return fmt.Errorf("source code exceeds %d byte limit", MaxSourceBytes)
	}

	rules, ok := langRules[language]
	if !ok {
		return fmt.Errorf("unsupported language: %s", language)
	}

	for _, r := range commonBlocked {
		if r.re.MatchString(code) {
			return fmt.Errorf("blocked by security check: %s", r.reason)
		}
	}

	stripped := StripComments(language, code)
	for _, r := range rules {
		if r.re.MatchString(stripped) {
			return fmt.Errorf("blocked by security check: %s", r.reason)
		}
	}

	return nil
}
