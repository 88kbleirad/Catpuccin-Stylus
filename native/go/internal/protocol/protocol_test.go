package protocol_test

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/protocol"
)

func TestValidDomain(t *testing.T) {
	// The grammar is the one docs/native/ipc-protocol.md fixed in Phase 14: labels of
	// at most 63 bytes and a final label of at least two letters, so a punycode label is
	// fine and a punycode *top-level* domain is deliberately not.
	valid := []string{
		"example.com",
		"a.bcd",
		"xn--d1acufc.com",
		"old.reddit.com",
		"web.telegram.org",
		strings.Repeat("a", 63) + ".com",
	}
	for _, domain := range valid {
		if !protocol.ValidDomain(domain) {
			t.Errorf("%q must be a valid domain", domain)
		}
	}
	invalid := []string{
		"",
		"Example.com",
		"example",
		"example.com.",
		".example.com",
		"-example.com",
		"example-.com",
		"exam..ple.com",
		"https://example.com/x",
		"example.com:443",
		"255.255.255.255",
		strings.Repeat("a", 64) + ".com",
		"a.b.c.d",
		"xn--d1acufc.xn--p1ai",
		strings.Repeat("a", 63) + "." + strings.Repeat("b", 63) + "." + strings.Repeat("c", 63) + "." + strings.Repeat("d", 63) + ".example",
	}
	for _, domain := range invalid {
		if protocol.ValidDomain(domain) {
			t.Errorf("%q must be refused", domain)
		}
	}
}

// TestEveryRoutedDomainIsAccepted is the guard that matters: the daemon validates
// exclusions with the same grammar the routing table is built from, so a domain the
// collection routes must never be refused as an exclusion.
func TestEveryRoutedDomainIsAccepted(t *testing.T) {
	raw, err := os.ReadFile("../../../shared/routing.json")
	if err != nil {
		t.Fatalf("cannot read the generated routing table: %v", err)
	}
	var routing struct {
		Adapters []struct {
			Slug    string   `json:"slug"`
			Domains []string `json:"domains"`
		} `json:"adapters"`
	}
	if err := json.Unmarshal(raw, &routing); err != nil {
		t.Fatalf("routing.json is not valid JSON: %v", err)
	}
	if len(routing.Adapters) == 0 {
		t.Fatal("the routing table is empty")
	}
	count := 0
	for _, adapter := range routing.Adapters {
		for _, domain := range adapter.Domains {
			count++
			if !protocol.ValidDomain(domain) {
				t.Errorf("%s routes %q, which the exclusion grammar refuses", adapter.Slug, domain)
			}
		}
	}
	if count == 0 {
		t.Fatal("no domain to check")
	}
}

func TestValidID(t *testing.T) {
	for _, id := range []string{"a", "abc-123", "cli.4:9", strings.Repeat("x", 64)} {
		if !protocol.ValidID(id) {
			t.Errorf("%q must be a valid id", id)
		}
	}
	for _, id := range []string{"", "a b", "a/b", "a\"b", "a\nb", strings.Repeat("x", 65)} {
		if protocol.ValidID(id) {
			t.Errorf("%q must be refused", id)
		}
	}
	if protocol.SafeID("a b") != "" || protocol.SafeID("ok") != "ok" {
		t.Error("SafeID must echo only what matches the grammar")
	}
}

func TestParseRefusesWhatIsNotThisProtocol(t *testing.T) {
	cases := []struct {
		name string
		line string
		code string
	}{
		{"not json", "]", protocol.CodeBadRequest},
		{"not an object", `[]`, protocol.CodeBadRequest},
		{"no version", `{"id":"a","method":"status"}`, protocol.CodeUnsupportedVersion},
		{"other version", `{"v":9,"id":"a","method":"status"}`, protocol.CodeUnsupportedVersion},
		{"version is a string", `{"v":"1","id":"a","method":"status"}`, protocol.CodeBadRequest},
		{"no id", `{"v":1,"method":"status"}`, protocol.CodeBadRequest},
		{"id is a number", `{"v":1,"id":7,"method":"status"}`, protocol.CodeBadRequest},
		{"id has a space", `{"v":1,"id":"a b","method":"status"}`, protocol.CodeBadRequest},
	}
	for _, testCase := range cases {
		request, problem := protocol.Parse([]byte(testCase.line))
		if problem == nil {
			t.Errorf("%s: accepted (%+v)", testCase.name, request)
			continue
		}
		if problem.Code != testCase.code {
			t.Errorf("%s: got %s, want %s", testCase.name, problem.Code, testCase.code)
		}
	}

	// A readable envelope survives a version refusal so the caller can match the
	// reply; an unusable one does not.
	refused, problem := protocol.Parse([]byte(`{"v":9,"id":"c1.7","method":"status"}`))
	if problem == nil || refused == nil || protocol.SafeID(refused.ID) != "c1.7" {
		t.Fatalf("a version refusal must echo a usable id: %+v (%v)", refused, problem)
	}
	unusable, _ := protocol.Parse([]byte(`{"v":9,"id":"a b","method":"status"}`))
	if unusable == nil || protocol.SafeID(unusable.ID) != "" {
		t.Fatal("an unusable id must not be reflected")
	}

	request, problem := protocol.Parse([]byte(`{"v":1,"id":"ok","method":"set-theme","source":"cli","params":{"flavor":"mocha"}}`))
	if problem != nil {
		t.Fatalf("a well-formed request was refused: %v", problem)
	}
	if request.Method != protocol.MethodSetTheme || request.Source != protocol.SourceCLI {
		t.Fatalf("the request lost fields: %+v", request)
	}
	params := protocol.SetThemeParams{}
	if problem := request.DecodeParams(&params); problem != nil {
		t.Fatalf("params: %v", problem)
	}
	if params.Flavor == nil || *params.Flavor != "mocha" || params.Accent != nil {
		t.Fatalf("the patch must carry only what was sent: %+v", params)
	}
}

func TestDecodeParamsRefusesMismatches(t *testing.T) {
	request, problem := protocol.Parse([]byte(`{"v":1,"id":"a","method":"set-theme","params":{"flavor":7}}`))
	if problem != nil {
		t.Fatalf("parse: %v", problem)
	}
	var params protocol.SetThemeParams
	if problem := request.DecodeParams(&params); problem == nil || problem.Code != protocol.CodeInvalidParams {
		t.Fatalf("a wrong type must be invalid-params, got %+v", problem)
	}

	empty, _ := protocol.Parse([]byte(`{"v":1,"id":"a","method":"status"}`))
	if problem := empty.DecodeParams(&params); problem != nil {
		t.Fatalf("absent params are not an error: %v", problem)
	}
	null, _ := protocol.Parse([]byte(`{"v":1,"id":"a","method":"status","params":null}`))
	if problem := null.DecodeParams(&params); problem != nil {
		t.Fatalf("null params are not an error: %v", problem)
	}
}

func TestSourceLabelsAreNotTrusted(t *testing.T) {
	if protocol.SourceOf("cli") != protocol.SourceCLI {
		t.Error("cli must be accepted")
	}
	if protocol.SourceOf("host") != protocol.SourceHost {
		t.Error("host must be accepted")
	}
	if protocol.SourceOf("anything else") != protocol.SourceUnknown {
		t.Error("an unknown source must be recorded as unknown")
	}
}

func TestLimitsAreTheDocumentedOnes(t *testing.T) {
	if protocol.MaxLineBytes != 64<<10 {
		t.Errorf("the line cap is %d", protocol.MaxLineBytes)
	}
	if protocol.MaxExclusions != 2048 {
		t.Errorf("the exclusion cap is %d", protocol.MaxExclusions)
	}
	if protocol.SubscribeEventBuffer != 1 {
		t.Errorf("a subscriber must keep at most one pending event, got %d", protocol.SubscribeEventBuffer)
	}
	methods := protocol.Methods()
	if len(methods) != 6 {
		t.Fatalf("expected the six documented methods, got %v", methods)
	}
	for _, want := range []string{protocol.MethodGetState, protocol.MethodStatus, protocol.MethodSetTheme, protocol.MethodSubscribe, protocol.MethodExcludeDomain, protocol.MethodIncludeDomain} {
		found := false
		for _, method := range methods {
			if method == want {
				found = true
			}
		}
		if !found {
			t.Errorf("%s is missing from the method list", want)
		}
	}
}

func TestErrorCarriesAMachineReadableCode(t *testing.T) {
	problem := protocol.Errorf(protocol.CodeUnknownFlavor, "unknown flavor %q", "nord")
	if problem.Code != protocol.CodeUnknownFlavor || problem.Error() == "" {
		t.Fatalf("unexpected error: %+v", problem)
	}
}
