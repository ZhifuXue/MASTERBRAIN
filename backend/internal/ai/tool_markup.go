package ai

import (
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
)

// parsedTextToolCall represents a tool invocation extracted from model content text
// (e.g. DeepSeek V4/V3.2 <｜DSML｜calls>, Qwen/MiniMax <tool_call>, or XML <function_calls>).
type parsedTextToolCall struct {
	Name     string
	ArgsJSON string
}

var allowedWorkspaceTools = map[string]bool{
	"read_workspace_file":  true,
	"search_workspace":     true,
	"list_workspace_files": true,
}

var (
	// DeepSeek DSML (supports BOTH full-width ｜ U+FF5C and ASCII |)
	reDSMLInvoke = regexp.MustCompile(`(?s)<[｜|]DSML[｜|]invoke\s+name=["']([^"']+)["'][^>]*>(.*?)</[｜|]DSML[｜|]invoke>`)
	reDSMLParam  = regexp.MustCompile(`(?s)<[｜|]DSML[｜|]parameter\s+name=["']([^"']+)["'](?:\s+string=["'](true|false)["'])?[^>]*>(.*?)</[｜|]DSML[｜|]parameter>`)

	// DeepSeek legacy tool_call token format
	reDeepSeekTokenCall = regexp.MustCompile("(?s)<[｜|]tool[▁_]call[▁_]begin[｜|]>\\s*(?:function\\s*)?<[｜|]tool[▁_]sep[｜|]>\\s*([A-Za-z0-9_]+)\\s*(?:```(?:json)?\\s*)?(\\{.*?\\})(?:\\s*```)?\\s*<[｜|]tool[▁_]call[▁_]end[｜|]>")

	// Qwen / Hermes / MiniMax / Ollama JSON-in-tag or XML-in-tag format
	reQwenToolCall     = regexp.MustCompile(`(?s)<[｜|]?tool_call[｜|]?>\s*(.*?)\s*</[｜|]?tool_call[｜|]?>`)
	reQwenFuncXML      = regexp.MustCompile(`(?s)<function=([A-Za-z0-9_]+)>\s*(.*?)\s*</function>`)
	reQwenParamXML     = regexp.MustCompile(`(?s)<parameter=([A-Za-z0-9_]+)>\s*(.*?)\s*</parameter>`)
	reGLMArgPair       = regexp.MustCompile(`(?s)<arg_key>\s*([^<]+?)\s*</arg_key>\s*<arg_value>\s*(.*?)\s*</arg_value>`)

	// Generic XML / MiniMax <minimax:tool_call><invoke name="..."><parameter name="...">...</parameter></invoke></minimax:tool_call>
	reXMLInvoke = regexp.MustCompile(`(?s)<invoke\s+name=["']([^"']+)["'][^>]*>(.*?)</invoke>`)
	reXMLParam  = regexp.MustCompile(`(?s)<parameter\s+name=["']([^"']+)["'](?:\s+string=["'](true|false)["'])?[^>]*>(.*?)</parameter>`)
)

func decodeTypedParamValue(val string, isStringAttr string) interface{} {
	if isStringAttr == "false" {
		trimmed := strings.TrimSpace(val)
		if trimmed == "true" {
			return true
		}
		if trimmed == "false" {
			return false
		}
		if trimmed == "null" {
			return nil
		}
		if iv, err := strconv.Atoi(trimmed); err == nil {
			return iv
		}
		if fv, err := strconv.ParseFloat(trimmed, 64); err == nil {
			return fv
		}
		var parsed interface{}
		if json.Unmarshal([]byte(trimmed), &parsed) == nil {
			return parsed
		}
	}
	return val
}

// parseTextToolCalls extracts read-only workspace tool calls emitted inside text content
// by models/proxies that do not populate OpenAI delta.tool_calls (DeepSeek V4/V3.2 DSML,
// Qwen3/Qwen4/Ollama <tool_call>, Zhipu GLM <arg_key>, MiniMax <minimax:tool_call>, XML <function_calls>).
func parseTextToolCalls(raw string) []parsedTextToolCall {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var calls []parsedTextToolCall

	// 1. DeepSeek DSML (<｜DSML｜calls> ... <｜DSML｜invoke name="..."> ... </｜DSML｜calls>)
	if strings.Contains(raw, "DSML") {
		for _, inv := range reDSMLInvoke.FindAllStringSubmatch(raw, 12) {
			name := strings.TrimSpace(inv[1])
			if !allowedWorkspaceTools[name] {
				continue
			}
			args := map[string]interface{}{}
			for _, pm := range reDSMLParam.FindAllStringSubmatch(inv[2], 16) {
				pName := strings.TrimSpace(pm[1])
				pStrFlag := strings.TrimSpace(pm[2])
				pVal := pm[3]
				if pName != "" {
					args[pName] = decodeTypedParamValue(pVal, pStrFlag)
				}
			}
			b, _ := json.Marshal(args)
			calls = append(calls, parsedTextToolCall{Name: name, ArgsJSON: string(b)})
		}
		if len(calls) > 0 {
			return calls
		}
	}

	// 2. DeepSeek token-based tool call (<｜tool▁call▁begin｜>...)
	if strings.Contains(raw, "tool▁call") || strings.Contains(raw, "tool_call_begin") {
		for _, m := range reDeepSeekTokenCall.FindAllStringSubmatch(raw, 12) {
			name := strings.TrimSpace(m[1])
			if !allowedWorkspaceTools[name] {
				continue
			}
			calls = append(calls, parsedTextToolCall{Name: name, ArgsJSON: strings.TrimSpace(m[2])})
		}
		if len(calls) > 0 {
			return calls
		}
	}

	// 3. Qwen / Hermes / GLM / Ollama (<tool_call>...</tool_call>)
	if strings.Contains(raw, "tool_call") {
		for _, m := range reQwenToolCall.FindAllStringSubmatch(raw, 12) {
			body := strings.TrimSpace(m[1])
			// 3a. JSON payload: {"name": "...", "arguments": {...}}
			if strings.HasPrefix(body, "{") {
				var obj struct {
					Name      string          `json:"name"`
					Arguments json.RawMessage `json:"arguments"`
				}
				if json.Unmarshal([]byte(body), &obj) == nil && allowedWorkspaceTools[strings.TrimSpace(obj.Name)] {
					argsStr := strings.TrimSpace(string(obj.Arguments))
					if argsStr == "" {
						argsStr = "{}"
					} else if strings.HasPrefix(argsStr, `"`) {
						var unquoted string
						if json.Unmarshal(obj.Arguments, &unquoted) == nil {
							argsStr = unquoted
						}
					}
					calls = append(calls, parsedTextToolCall{Name: strings.TrimSpace(obj.Name), ArgsJSON: argsStr})
					continue
				}
			}
			// 3b. Qwen3-Coder XML format: <function=name><parameter=k>v</parameter></function>
			if fm := reQwenFuncXML.FindStringSubmatch(body); fm != nil {
				name := strings.TrimSpace(fm[1])
				if allowedWorkspaceTools[name] {
					args := map[string]interface{}{}
					for _, pm := range reQwenParamXML.FindAllStringSubmatch(fm[2], 16) {
						k := strings.TrimSpace(pm[1])
						if k != "" {
							args[k] = strings.TrimSpace(pm[2])
						}
					}
					b, _ := json.Marshal(args)
					calls = append(calls, parsedTextToolCall{Name: name, ArgsJSON: string(b)})
					continue
				}
			}
			// 3c. Zhipu GLM format: func_name\n<arg_key>k</arg_key><arg_value>v</arg_value>
			if strings.Contains(body, "<arg_key>") {
				firstLine := strings.TrimSpace(strings.SplitN(body, "\n", 2)[0])
				if idx := strings.Index(firstLine, "<"); idx >= 0 {
					firstLine = strings.TrimSpace(firstLine[:idx])
				}
				if allowedWorkspaceTools[firstLine] {
					args := map[string]interface{}{}
					for _, pm := range reGLMArgPair.FindAllStringSubmatch(body, 16) {
						k := strings.TrimSpace(pm[1])
						if k != "" {
							args[k] = strings.TrimSpace(pm[2])
						}
					}
					b, _ := json.Marshal(args)
					calls = append(calls, parsedTextToolCall{Name: firstLine, ArgsJSON: string(b)})
					continue
				}
			}
		}
		if len(calls) > 0 {
			return calls
		}
	}

	// 4. Generic XML / MiniMax (<minimax:tool_call> / <function_calls><invoke name="...">...</invoke></function_calls>)
	if strings.Contains(raw, "<function_calls>") || strings.Contains(raw, "<minimax:tool_call>") || strings.Contains(raw, "<invoke ") {
		for _, inv := range reXMLInvoke.FindAllStringSubmatch(raw, 12) {
			name := strings.TrimSpace(inv[1])
			if !allowedWorkspaceTools[name] {
				continue
			}
			args := map[string]interface{}{}
			for _, pm := range reXMLParam.FindAllStringSubmatch(inv[2], 16) {
				pName := strings.TrimSpace(pm[1])
				pStrFlag := strings.TrimSpace(pm[2])
				if pName != "" {
					args[pName] = decodeTypedParamValue(pm[3], pStrFlag)
				}
			}
			b, _ := json.Marshal(args)
			calls = append(calls, parsedTextToolCall{Name: name, ArgsJSON: string(b)})
		}
	}
	return calls
}

type markupPair struct {
	open  string
	close string
}

var thinkMarkupPairs = []markupPair{
	{open: "<think>", close: "</think>"},
	{open: "<thought>", close: "</thought>"},
	{open: "<reasoning>", close: "</reasoning>"},
}

var toolMarkupPairs = []markupPair{
	{open: "<｜DSML｜function_calls>", close: "</｜DSML｜function_calls>"},
	{open: "<|DSML|function_calls>", close: "</|DSML|function_calls>"},
	{open: "<｜DSML｜calls>", close: "</｜DSML｜calls>"},
	{open: "<|DSML|calls>", close: "</|DSML|calls>"},
	{open: "<｜DSML｜invoke", close: "</｜DSML｜invoke>"},
	{open: "<|DSML|invoke", close: "</|DSML|invoke>"},
	{open: "<｜tool▁calls▁begin｜>", close: "<｜tool▁calls▁end｜>"},
	{open: "<|tool_calls_begin|>", close: "<|tool_calls_end|>"},
	{open: "<｜tool▁call▁begin｜>", close: "<｜tool▁call▁end｜>"},
	{open: "<minimax:tool_call>", close: "</minimax:tool_call>"},
	{open: "<|tool_call|>", close: "</|tool_call|>"},
	{open: "<tool_call>", close: "</tool_call>"},
	{open: "<function_calls>", close: "</function_calls>"},
	{open: "<invoke ", close: "</invoke>"},
}

var allOpenTokens = func() []string {
	var out []string
	for _, p := range thinkMarkupPairs {
		out = append(out, p.open)
	}
	for _, p := range toolMarkupPairs {
		out = append(out, p.open)
	}
	return out
}()

// inlineMarkupFilter is a chunk-boundary-safe streaming filter that routes <think>...</think>
// into the thinking channel and suppresses raw DSML / XML / <tool_call> tool-invocation markup
// from leaking into user-visible chat chunks.
type inlineMarkupFilter struct {
	send       func(evt, text string)
	buf        string
	inThink    bool
	thinkClose string
	inTool     bool
	toolClose  string
	cleanProse strings.Builder
}

func newInlineMarkupFilter(send func(evt, text string)) *inlineMarkupFilter {
	return &inlineMarkupFilter{send: send}
}

func (f *inlineMarkupFilter) emitChunk(s string) {
	if s == "" {
		return
	}
	f.cleanProse.WriteString(s)
	f.send("chunk", s)
}

func (f *inlineMarkupFilter) CleanProse() string {
	return strings.TrimSpace(f.cleanProse.String())
}

// partialTagPrefixLen returns the longest suffix of s that is a proper prefix of any tag in tags.
func partialTagPrefixLen(s string, tags []string) int {
	maxHold := 0
	for _, tag := range tags {
		limit := len(tag) - 1
		if limit > len(s) {
			limit = len(s)
		}
		for n := limit; n > maxHold; n-- {
			if strings.HasSuffix(s, tag[:n]) {
				maxHold = n
				break
			}
		}
	}
	return maxHold
}

func (f *inlineMarkupFilter) Write(chunk string) {
	if chunk == "" {
		return
	}
	f.buf += chunk

	for len(f.buf) > 0 {
		if f.inThink {
			closeTag := f.thinkClose
			if closeTag == "" {
				closeTag = "</think>"
			}
			if idx := strings.Index(f.buf, closeTag); idx >= 0 {
				if idx > 0 {
					f.send("thinking", f.buf[:idx])
				}
				f.inThink = false
				f.thinkClose = ""
				f.buf = f.buf[idx+len(closeTag):]
				continue
			}
			hold := partialTagPrefixLen(f.buf, []string{closeTag})
			emit := len(f.buf) - hold
			if emit > 0 {
				f.send("thinking", f.buf[:emit])
				f.buf = f.buf[emit:]
			}
			return
		}

		if f.inTool {
			if idx := strings.Index(f.buf, f.toolClose); idx >= 0 {
				f.inTool = false
				f.buf = f.buf[idx+len(f.toolClose):]
				f.toolClose = ""
				// Trim leading blank newline right after suppressed tool tag
				f.buf = strings.TrimLeft(f.buf, "\r\n")
				continue
			}
			// Discard suppressed tool body while retaining enough tail to match toolClose
			hold := len(f.toolClose) - 1
			if len(f.buf) > hold {
				f.buf = f.buf[len(f.buf)-hold:]
			}
			return
		}

		// Find earliest opening marker (<think>/<thought>/<reasoning> or any tool markup opener)
		earliestIdx := -1
		earliestTag := ""
		earliestClose := ""
		isThinkTag := false

		for _, pair := range thinkMarkupPairs {
			if idx := strings.Index(f.buf, pair.open); idx >= 0 {
				if earliestIdx < 0 || idx < earliestIdx {
					earliestIdx = idx
					earliestTag = pair.open
					earliestClose = pair.close
					isThinkTag = true
				}
			}
		}
		for _, pair := range toolMarkupPairs {
			if idx := strings.Index(f.buf, pair.open); idx >= 0 {
				if earliestIdx < 0 || idx < earliestIdx {
					earliestIdx = idx
					earliestTag = pair.open
					earliestClose = pair.close
					isThinkTag = false
				}
			}
		}

		if earliestIdx >= 0 {
			if earliestIdx > 0 {
				f.emitChunk(f.buf[:earliestIdx])
			}
			f.buf = f.buf[earliestIdx+len(earliestTag):]
			if isThinkTag {
				f.inThink = true
				f.thinkClose = earliestClose
			} else {
				f.inTool = true
				f.toolClose = earliestClose
			}
			continue
		}

		// No complete tag found — flush everything except any potential partial tag prefix at end
		hold := partialTagPrefixLen(f.buf, allOpenTokens)
		emit := len(f.buf) - hold
		if emit > 0 {
			f.emitChunk(f.buf[:emit])
			f.buf = f.buf[emit:]
		}
		return
	}
}

func (f *inlineMarkupFilter) Flush() {
	if f.buf == "" {
		return
	}
	if f.inThink {
		f.send("thinking", f.buf)
	} else if !f.inTool {
		f.emitChunk(f.buf)
	}
	f.buf = ""
}
