package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"jetlite-core/internal/netproxy"
	"jetlite-core/internal/sysproc"
)

const (
	defaultModelsDevURL        = "https://models.dev/api.json"
	defaultOpenRouterModelsURL = "https://openrouter.ai/api/v1/models"
	liveRegistryTTL            = 30 * time.Minute
)

// ModelCatalogItem carries rich live metadata for each discovered AI model so the IDE dropdown
// can highlight brand-new releases, release dates, context windows, and discovery source.
type ModelCatalogItem struct {
	ID          string `json:"id"`
	Name        string `json:"name,omitempty"`
	ReleaseDate string `json:"releaseDate,omitempty"` // YYYY-MM-DD
	ContextLen  int    `json:"contextLen,omitempty"`
	Source      string `json:"source,omitempty"` // "remote-api", "models.dev", "openrouter", "cli", "ollama-local", "preset"
	IsNew       bool   `json:"isNew,omitempty"`  // released within last 90 days
}

// SetLiveRegistryURLs overrides the live public model catalog URLs (used in tests or custom enterprise mirrors).
func (m *Manager) SetLiveRegistryURLs(modelsDevURL, openRouterURL string) {
	m.regMu.Lock()
	defer m.regMu.Unlock()
	m.modelsDevURL = strings.TrimSpace(modelsDevURL)
	m.openRouterModelsURL = strings.TrimSpace(openRouterURL)
	m.liveCatalogCache = nil
	m.liveCatalogFetched = time.Time{}
	m.liveCatalogSource = ""
}

func (m *Manager) getRegistryURLs() (string, string) {
	m.regMu.Lock()
	defer m.regMu.Unlock()
	md := m.modelsDevURL
	if md == "" {
		md = defaultModelsDevURL
	}
	or := m.openRouterModelsURL
	if or == "" {
		or = defaultOpenRouterModelsURL
	}
	return md, or
}

var reExcludedModelNoise = regexp.MustCompile(`(?i)(?:^|/|-)(?:embedding|text-embedding|imagen|veo|tts|whisper|transcribe|dall-e|moderation|realtime|audio|sora|search-api|healthcare|live-translate|aqa|bison|gecko|speech|rerank|vision-preview-old)(?:$|-|:)|:(?:batch|tee|exacto|nitro|floor)$`)

func isUsableChatCodingModel(id, status string) bool {
	id = strings.TrimSpace(id)
	if id == "" || len(id) > 120 {
		return false
	}
	if strings.EqualFold(status, "deprecated") {
		return false
	}
	if reExcludedModelNoise.MatchString(id) {
		return false
	}
	return true
}

func isRecentRelease(releaseDate string) bool {
	if len(releaseDate) < 10 {
		return false
	}
	t, err := time.Parse("2006-01-02", releaseDate[:10])
	if err != nil {
		return false
	}
	return time.Since(t) <= 95*24*time.Hour && time.Since(t) >= -7*24*time.Hour
}

func sortModelCatalogNewestFirst(items []ModelCatalogItem) {
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].ReleaseDate != items[j].ReleaseDate {
			return items[i].ReleaseDate > items[j].ReleaseDate
		}
		// Prefer non-preview/non-exp over preview when release date ties, then higher version string
		iPrev := strings.Contains(strings.ToLower(items[i].ID), "preview") || strings.Contains(strings.ToLower(items[i].ID), "exp")
		jPrev := strings.Contains(strings.ToLower(items[j].ID), "preview") || strings.Contains(strings.ToLower(items[j].ID), "exp")
		if iPrev != jPrev {
			return !iPrev
		}
		return items[i].ID > items[j].ID
	})
}

func dedupeCatalogItems(groups ...[]ModelCatalogItem) []ModelCatalogItem {
	seen := map[string]int{}
	var out []ModelCatalogItem
	for _, g := range groups {
		for _, it := range g {
			id := strings.TrimSpace(it.ID)
			if id == "" {
				continue
			}
			it.ID = id
			if idx, ok := seen[id]; ok {
				// Enrich existing entry if later group carries missing metadata
				if out[idx].ReleaseDate == "" && it.ReleaseDate != "" {
					out[idx].ReleaseDate = it.ReleaseDate
					out[idx].IsNew = it.IsNew
				}
				if out[idx].ContextLen == 0 && it.ContextLen > 0 {
					out[idx].ContextLen = it.ContextLen
				}
				if out[idx].Name == "" && it.Name != "" {
					out[idx].Name = it.Name
				}
				continue
			}
			seen[id] = len(out)
			out = append(out, it)
		}
	}
	return out
}

func catalogIDs(items []ModelCatalogItem) []string {
	out := make([]string, 0, len(items))
	for _, it := range items {
		if it.ID != "" {
			out = append(out, it.ID)
		}
	}
	return out
}

// relevantModelsDevKeys limits parsed memory footprint to ONLY the providers MASTERBRAIN supports.
var relevantModelsDevKeys = map[string]bool{
	"google":                 true,
	"anthropic":              true,
	"openai":                 true,
	"deepseek":               true,
	"volcengine":             true,
	"volcengine-coding-plan": true,
	"minimax":                true,
	"minimax-cn":             true,
	"alibaba":                true,
	"alibaba-cn":             true,
	"zhipuai":                true,
	"zhipuai-coding-plan":    true,
	"moonshotai":             true,
	"moonshotai-cn":          true,
	"siliconflow":            true,
	"siliconflow-cn":         true,
	"openrouter":             true,
}

func parseModelsDevCatalog(body []byte) map[string][]ModelCatalogItem {
	var raw map[string]struct {
		Models map[string]struct {
			ID          string `json:"id"`
			Name        string `json:"name"`
			ReleaseDate string `json:"release_date"`
			Status      string `json:"status"`
			Limit       struct {
				Context int `json:"context"`
			} `json:"limit"`
		} `json:"models"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil
	}
	parsed := make(map[string][]ModelCatalogItem, len(relevantModelsDevKeys))
	for provKey, provObj := range raw {
		if !relevantModelsDevKeys[provKey] {
			continue
		}
		var list []ModelCatalogItem
		for modelKey, meta := range provObj.Models {
			id := strings.TrimSpace(meta.ID)
			if id == "" {
				id = strings.TrimSpace(modelKey)
			}
			if !isUsableChatCodingModel(id, meta.Status) {
				continue
			}
			rel := strings.TrimSpace(meta.ReleaseDate)
			list = append(list, ModelCatalogItem{
				ID:          id,
				Name:        strings.TrimSpace(meta.Name),
				ReleaseDate: rel,
				ContextLen:  meta.Limit.Context,
				Source:      "models.dev",
				IsNew:       isRecentRelease(rel),
			})
		}
		sortModelCatalogNewestFirst(list)
		if len(list) > 80 {
			list = list[:80]
		}
		if len(list) > 0 {
			parsed[provKey] = list
		}
	}
	return parsed
}

func parseOpenRouterCatalog(body []byte) map[string][]ModelCatalogItem {
	var wrapper struct {
		Data []struct {
			ID            string `json:"id"`
			Name          string `json:"name"`
			Created       int64  `json:"created"`
			ContextLength int    `json:"context_length"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &wrapper); err != nil || len(wrapper.Data) == 0 {
		return nil
	}
	parsed := map[string][]ModelCatalogItem{}
	for _, d := range wrapper.Data {
		fullID := strings.TrimSpace(d.ID)
		if fullID == "" || !isUsableChatCodingModel(fullID, "") {
			continue
		}
		rel := ""
		if d.Created > 1577836800 { // after 2020-01-01
			rel = time.Unix(d.Created, 0).UTC().Format("2006-01-02")
		}
		item := ModelCatalogItem{
			ID:          fullID,
			Name:        strings.TrimSpace(d.Name),
			ReleaseDate: rel,
			ContextLen:  d.ContextLength,
			Source:      "openrouter",
			IsNew:       isRecentRelease(rel),
		}
		parsed["openrouter"] = append(parsed["openrouter"], item)

		// Also strip vendor prefix into direct provider buckets so every provider benefits on fallback!
		parts := strings.SplitN(fullID, "/", 2)
		if len(parts) != 2 {
			continue
		}
		vendor := strings.ToLower(parts[0])
		slug := strings.TrimSpace(parts[1])
		if slug == "" || strings.Contains(slug, ":") {
			continue
		}
		directItem := item
		directItem.ID = slug
		switch vendor {
		case "google":
			parsed["google"] = append(parsed["google"], directItem)
		case "anthropic":
			// OpenRouter uses dots (claude-sonnet-5.5), Anthropic official uses hyphens (claude-sonnet-5-5)
			parsed["anthropic"] = append(parsed["anthropic"], directItem)
		case "openai":
			parsed["openai"] = append(parsed["openai"], directItem)
		case "deepseek":
			parsed["deepseek"] = append(parsed["deepseek"], directItem)
		case "qwen":
			parsed["alibaba-cn"] = append(parsed["alibaba-cn"], directItem)
		case "minimax":
			parsed["minimax-cn"] = append(parsed["minimax-cn"], directItem)
		case "z-ai", "zhipu":
			parsed["zhipuai"] = append(parsed["zhipuai"], directItem)
		case "moonshotai":
			parsed["moonshotai-cn"] = append(parsed["moonshotai-cn"], directItem)
		case "bytedance", "bytedance-seed":
			parsed["volcengine"] = append(parsed["volcengine"], directItem)
		}
	}
	for k := range parsed {
		sortModelCatalogNewestFirst(parsed[k])
		if k == "openrouter" && len(parsed[k]) > 160 {
			parsed[k] = parsed[k][:160]
		} else if k != "openrouter" && len(parsed[k]) > 60 {
			parsed[k] = parsed[k][:60]
		}
	}
	return parsed
}

// fetchLiveRegistryCatalog pulls the latest public real-time model directory from models.dev (primary)
// or OpenRouter (secondary fallback), caching the compact parsed result for 30 minutes (bypassed on forceRefresh).
func (m *Manager) fetchLiveRegistryCatalog(ctx context.Context, forceRefresh bool) (map[string][]ModelCatalogItem, string, time.Time) {
	m.regMu.Lock()
	if !forceRefresh && len(m.liveCatalogCache) > 0 && time.Since(m.liveCatalogFetched) < liveRegistryTTL {
		cache := m.liveCatalogCache
		src := m.liveCatalogSource
		ts := m.liveCatalogFetched
		m.regMu.Unlock()
		return cache, src, ts
	}
	m.regMu.Unlock()

	mdURL, orURL := m.getRegistryURLs()
	fCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	client := netproxy.NewClient(5 * time.Second)

	fetchBytes := func(u string, maxBytes int64) ([]byte, bool) {
		if strings.TrimSpace(u) == "" {
			return nil, false
		}
		req, err := http.NewRequestWithContext(fCtx, http.MethodGet, u, nil)
		if err != nil {
			return nil, false
		}
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", "MASTERBRAIN-IDE/2.0")
		resp, err := client.Do(req)
		if err != nil {
			return nil, false
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			return nil, false
		}
		b, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes))
		if err != nil || len(b) == 0 {
			return nil, false
		}
		return b, true
	}

	var parsed map[string][]ModelCatalogItem
	source := ""
	if b, ok := fetchBytes(mdURL, 16*1024*1024); ok {
		if p := parseModelsDevCatalog(b); len(p) > 0 {
			parsed = p
			source = "models.dev"
		}
	}
	if len(parsed) == 0 {
		if b, ok := fetchBytes(orURL, 8*1024*1024); ok {
			if p := parseOpenRouterCatalog(b); len(p) > 0 {
				parsed = p
				source = "openrouter"
			}
		}
	}

	if len(parsed) > 0 {
		now := time.Now()
		m.regMu.Lock()
		m.liveCatalogCache = parsed
		m.liveCatalogSource = source
		m.liveCatalogFetched = now
		m.regMu.Unlock()
		return parsed, source, now
	}

	// If refresh failed (e.g. offline), still return stale cache if we had one previously.
	m.regMu.Lock()
	defer m.regMu.Unlock()
	return m.liveCatalogCache, m.liveCatalogSource, m.liveCatalogFetched
}

func filterCatalogByPrefix(items []ModelCatalogItem, prefixes ...string) ([]ModelCatalogItem, []ModelCatalogItem) {
	var primary, secondary []ModelCatalogItem
	for _, it := range items {
		low := strings.ToLower(it.ID)
		matched := false
		for _, p := range prefixes {
			if strings.HasPrefix(low, p) || strings.Contains(low, "/"+p) {
				matched = true
				break
			}
		}
		if matched {
			primary = append(primary, it)
		} else {
			secondary = append(secondary, it)
		}
	}
	return primary, secondary
}

func sliceTop(items []ModelCatalogItem, limit int) []ModelCatalogItem {
	if len(items) <= limit {
		return items
	}
	return items[:limit]
}

// lookupRegistryForProvider maps a MASTERBRAIN provider ID to its real-time catalog slice.
func lookupRegistryForProvider(providerID string, catalog map[string][]ModelCatalogItem) []ModelCatalogItem {
	if len(catalog) == 0 {
		return nil
	}
	switch providerID {
	case "antigravity":
		// Antigravity supports Gemini flagship (newest first) + Claude + OpenAI/Codex + default auto-router
		g := sliceTop(catalog["google"], 24)
		a := sliceTop(catalog["anthropic"], 10)
		o := sliceTop(catalog["openai"], 10)
		return dedupeCatalogItems(g, a, o, []ModelCatalogItem{{ID: "default", Name: "Auto / Default", Source: "cli"}})
	case "gemini":
		return sliceTop(catalog["google"], 32)
	case "claude", "anthropic":
		return sliceTop(catalog["anthropic"], 32)
	case "codex", "openai-compat":
		return sliceTop(catalog["openai"], 36)
	case "deepseek":
		return sliceTop(catalog["deepseek"], 24)
	case "doubao":
		merged := dedupeCatalogItems(catalog["volcengine"], catalog["volcengine-coding-plan"])
		prim, sec := filterCatalogByPrefix(merged, "doubao")
		return sliceTop(dedupeCatalogItems(prim, sec), 32)
	case "minimax":
		merged := dedupeCatalogItems(catalog["minimax-cn"], catalog["minimax"])
		prim, _ := filterCatalogByPrefix(merged, "minimax", "abab")
		if len(prim) > 0 {
			return sliceTop(prim, 24)
		}
		return sliceTop(merged, 24)
	case "qwen":
		merged := dedupeCatalogItems(catalog["alibaba-cn"], catalog["alibaba"])
		prim, sec := filterCatalogByPrefix(merged, "qwen", "qwq")
		return sliceTop(dedupeCatalogItems(prim, sliceTop(sec, 8)), 36)
	case "zhipu":
		return sliceTop(dedupeCatalogItems(catalog["zhipuai"], catalog["zhipuai-coding-plan"]), 28)
	case "kimi":
		return sliceTop(dedupeCatalogItems(catalog["moonshotai-cn"], catalog["moonshotai"]), 24)
	case "siliconflow":
		return sliceTop(dedupeCatalogItems(catalog["siliconflow-cn"], catalog["siliconflow"]), 45)
	case "openrouter":
		return sliceTop(catalog["openrouter"], 120)
	default:
		return nil
	}
}

// probeGoogleNativeModels calls Google's official `GET /v1beta/models?key=...` endpoint directly when
// the user configured a Gemini API key, stripping `models/` and keeping only `generateContent` models.
func probeGoogleNativeModels(ctx context.Context, apiKey string) []ModelCatalogItem {
	apiKey = strings.TrimSpace(apiKey)
	if apiKey == "" {
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key="+apiKey, nil)
	if err != nil {
		return nil
	}
	client := netproxy.NewClient(6 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil
	}
	var payload struct {
		Models []struct {
			Name                       string   `json:"name"`
			DisplayName                string   `json:"displayName"`
			InputTokenLimit            int      `json:"inputTokenLimit"`
			SupportedGenerationMethods []string `json:"supportedGenerationMethods"`
		} `json:"models"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 2*1024*1024)).Decode(&payload) != nil {
		return nil
	}
	var out []ModelCatalogItem
	for _, m := range payload.Models {
		supportsGen := false
		for _, meth := range m.SupportedGenerationMethods {
			if meth == "generateContent" || meth == "streamGenerateContent" {
				supportsGen = true
				break
			}
		}
		if !supportsGen {
			continue
		}
		id := strings.TrimPrefix(strings.TrimSpace(m.Name), "models/")
		if !isUsableChatCodingModel(id, "") {
			continue
		}
		out = append(out, ModelCatalogItem{
			ID:         id,
			Name:       strings.TrimSpace(m.DisplayName),
			ContextLen: m.InputTokenLimit,
			Source:     "remote-api",
		})
	}
	// Put newest generation (gemini-4*, gemini-3*, ...) at the top!
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].ID > out[j].ID
	})
	return out
}

var reCLIModelID = regexp.MustCompile(`\b((?:gemini|claude|gpt|o[1-9]|codex|deepseek|qwen|glm|kimi|minimax|doubao)-[A-Za-z0-9._-]+)\b`)

// probeLocalCLIModels inspects local desktop/CLI config files (and fast read-only model list commands)
// so any brand-new model configured in the user's installed Claude/Codex/Antigravity app is picked up immediately.
func probeLocalCLIModels(ctx context.Context, providerID, binPath string) []ModelCatalogItem {
	home, _ := os.UserHomeDir()
	var items []ModelCatalogItem

	addID := func(id string) {
		id = strings.TrimSpace(id)
		if id != "" && isUsableChatCodingModel(id, "") {
			items = append(items, ModelCatalogItem{ID: id, Source: "cli"})
		}
	}

	// 1. Read user's active configured model from local Desktop/CLI config files
	switch providerID {
	case "claude":
		if b, err := os.ReadFile(filepath.Join(home, ".claude", "settings.json")); err == nil {
			var cs struct {
				Model string `json:"model"`
			}
			if json.Unmarshal(b, &cs) == nil {
				addID(cs.Model)
			}
		}
	case "codex":
		if b, err := os.ReadFile(filepath.Join(home, ".codex", "config.toml")); err == nil {
			if mm := reTomlModel.FindStringSubmatch(string(b)); mm != nil {
				addID(mm[1])
			}
		}
	case "antigravity":
		for _, p := range []string{
			filepath.Join(home, ".gemini", "settings.json"),
			filepath.Join(home, ".antigravity", "config.json"),
			filepath.Join(home, ".antigravity", "settings.json"),
		} {
			if b, err := os.ReadFile(p); err == nil {
				var cfg map[string]interface{}
				if json.Unmarshal(b, &cfg) == nil {
					if mv, ok := cfg["model"].(string); ok {
						addID(mv)
					}
					if mv, ok := cfg["defaultModel"].(string); ok {
						addID(mv)
					}
				}
			}
		}
	}

	// 2. Fast, bounded read-only probe of `agy models` / `antigravity models` when installed
	if binPath != "" && providerID == "antigravity" {
		base := strings.ToLower(strings.TrimSuffix(filepath.Base(binPath), filepath.Ext(binPath)))
		if base == "agy" || base == "antigravity" {
			pCtx, cancel := context.WithTimeout(ctx, 1800*time.Millisecond)
			defer cancel()
			cmd := exec.CommandContext(pCtx, binPath, "models")
			sysproc.HideWindow(cmd)
			out, err := cmd.CombinedOutput()
			if err == nil && len(out) > 0 {
				for _, match := range reCLIModelID.FindAllStringSubmatch(string(out), 40) {
					addID(match[1])
				}
			}
		}
	}

	return dedupeCatalogItems(items)
}

func presetsToCatalogItems(presets []string, enrichedByID map[string]ModelCatalogItem) []ModelCatalogItem {
	out := make([]ModelCatalogItem, 0, len(presets))
	for _, id := range presets {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if rich, ok := enrichedByID[id]; ok {
			out = append(out, rich)
		} else {
			out = append(out, ModelCatalogItem{ID: id, Source: "preset"})
		}
	}
	return out
}

func buildRegistryLookupMap(catalog map[string][]ModelCatalogItem) map[string]ModelCatalogItem {
	idx := map[string]ModelCatalogItem{}
	for _, list := range catalog {
		for _, it := range list {
			if _, exists := idx[it.ID]; !exists {
				idx[it.ID] = it
			}
		}
	}
	return idx
}

func formatSyncTime(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.Format("2006-01-02 15:04")
}

// FetchModelsWithOptions executes MASTERBRAIN's 4-tier real-time model discovery pipeline:
// Tier 1: Direct provider `/models` (or native Google/Anthropic/Ollama/LM Studio API)
// Tier 2: Local Desktop/CLI config & binary probe
// Tier 3: Live public global model registry (models.dev -> OpenRouter fallback, zero-key, 30m TTL, instant on forceRefresh)
// Tier 4: Fresh late-2026 built-in offline presets (always merged so backward-compatible IDs remain selectable)
func (m *Manager) FetchModelsWithOptions(ctx context.Context, cfg ProviderConfig, forceRefresh bool) ModelsResult {
	// Hydrate missing fields from stored provider config if ID matches
	var stored *ProviderConfig
	if cfg.ID != "" {
		m.mu.RLock()
		for i := range m.providers {
			if m.providers[i].ID == cfg.ID {
				cp := m.providers[i]
				stored = &cp
				break
			}
		}
		m.mu.RUnlock()
	}
	if stored != nil {
		if cfg.Mode == "" {
			cfg.Mode = stored.Mode
		}
		if cfg.Command == "" {
			cfg.Command = stored.Command
		}
		if cfg.DetectedPath == "" {
			cfg.DetectedPath = stored.DetectedPath
		}
		if cfg.BaseURL == "" {
			cfg.BaseURL = stored.BaseURL
		}
		if strings.TrimSpace(cfg.APIKey) == "" {
			cfg.APIKey = stored.effectiveAPIKey()
		}
		if len(cfg.EnvVars) == 0 {
			cfg.EnvVars = stored.EnvVars
		}
		if len(cfg.PresetModels) == 0 {
			cfg.PresetModels = stored.PresetModels
		}
	}

	// Tier 1a: Local Ollama (/api/tags)
	if cfg.ID == "ollama" || strings.Contains(cfg.BaseURL, ":11434") {
		if live, ok := probeOllamaModels(cfg.BaseURL); ok && len(live) > 0 {
			liveItems := make([]ModelCatalogItem, 0, len(live))
			for _, id := range live {
				liveItems = append(liveItems, ModelCatalogItem{ID: id, Source: "ollama-local"})
			}
			mergedItems := dedupeCatalogItems(liveItems, presetsToCatalogItems(cfg.PresetModels, nil))
			ids := catalogIDs(mergedItems)
			m.cachePulledModels(cfg.ID, ids)
			return ModelsResult{
				OK:           true,
				Live:         true,
				Source:       "ollama-local",
				Models:       ids,
				ModelDetails: mergedItems,
				SyncedAt:     formatSyncTime(time.Now()),
				Message:      fmt.Sprintf("实时探测到本机 Ollama %d 个模型", len(live)),
			}
		}
	}

	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	apiKey := cfg.effectiveAPIKey()
	isKnownBuiltIn := stored != nil || lookupRegistryForProvider(cfg.ID, map[string][]ModelCatalogItem{"google": {{ID: "x"}}}) != nil

	// Tier 1b: Direct upstream `/models` API (for custom endpoints, local LM Studio, OpenRouter, or when user has an API Key)
	var directItems []ModelCatalogItem
	var lastErrMsg string
	isLocalHTTP := strings.Contains(base, "127.0.0.1") || strings.Contains(base, "localhost")
	shouldCallDirect := base != "" && (apiKey != "" || isLocalHTTP || cfg.ID == "openrouter" || !isKnownBuiltIn)

	if shouldCallDirect {
		fCtx, cancel := context.WithTimeout(ctx, 7*time.Second)
		defer cancel()
		client := netproxy.NewClient(7 * time.Second)

		// Google Gemini native /v1beta/models returns ALL brand-new Gemini models with context length!
		if (cfg.ID == "gemini" || strings.Contains(strings.ToLower(base), "generativelanguage.googleapis.com")) && apiKey != "" {
			directItems = probeGoogleNativeModels(fCtx, apiKey)
		}

		if len(directItems) == 0 {
			isAnthropic := isAnthropicProvider(&cfg)
			endpoints := []string{base + "/models"}
			if !strings.HasSuffix(base, "/v1") && !strings.HasSuffix(base, "/v3") && !strings.HasSuffix(base, "/v4") && !strings.HasSuffix(base, "/openai") {
				endpoints = append(endpoints, base+"/v1/models")
			}
			for _, ep := range endpoints {
				req, err := http.NewRequestWithContext(fCtx, http.MethodGet, ep, nil)
				if err != nil {
					continue
				}
				req.Header.Set("Accept", "application/json")
				if isAnthropic {
					if apiKey != "" {
						req.Header.Set("x-api-key", apiKey)
					}
					req.Header.Set("anthropic-version", "2023-06-01")
				} else if apiKey != "" {
					req.Header.Set("Authorization", "Bearer "+apiKey)
				}
				resp, err := client.Do(req)
				if err != nil {
					lastErrMsg = err.Error()
					continue
				}
				bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
				resp.Body.Close()
				if resp.StatusCode == 200 {
					liveIDs := parseModelsResponseJSON(bodyBytes)
					if len(liveIDs) > 0 {
						for _, id := range liveIDs {
							cleanID := strings.TrimPrefix(id, "models/")
							directItems = append(directItems, ModelCatalogItem{ID: cleanID, Source: "remote-api"})
						}
						break
					}
				} else if resp.StatusCode == 401 || resp.StatusCode == 403 {
					lastErrMsg = fmt.Sprintf("HTTP %d", resp.StatusCode)
				} else {
					lastErrMsg = fmt.Sprintf("HTTP %d", resp.StatusCode)
				}
			}
		}
	}

	// If this is a custom/non-built-in provider and direct upstream /models succeeded, return exact upstream list cleanly!
	if len(directItems) > 0 && stored == nil {
		mergedItems := dedupeCatalogItems(directItems, presetsToCatalogItems(cfg.PresetModels, nil))
		ids := catalogIDs(mergedItems)
		return ModelsResult{
			OK:           true,
			Live:         true,
			Source:       "remote-api",
			Models:       ids,
			ModelDetails: mergedItems,
			SyncedAt:     formatSyncTime(time.Now()),
			Message:      fmt.Sprintf("实时从服务端拉取到 %d 个可用模型", len(directItems)),
		}
	}

	// Tier 2: Local Desktop/CLI active config & model probe (for Claude / Codex / Antigravity)
	var cliItems []ModelCatalogItem
	if cfg.Mode == "cli" {
		bin := cfg.DetectedPath
		if bin == "" {
			bin = findCLIPath(cfg.Command)
		}
		cliItems = probeLocalCLIModels(ctx, cfg.ID, bin)
	}

	// Tier 3: Live Global Public Model Registry (models.dev primary, OpenRouter fallback — works ZERO-KEY for all built-in providers!)
	var registryItems []ModelCatalogItem
	var registrySource string
	var registrySynced time.Time
	var richByID map[string]ModelCatalogItem
	if cfg.ID != "" && cfg.ID != "ollama" && cfg.ID != "lmstudio" {
		catalog, src, ts := m.fetchLiveRegistryCatalog(ctx, forceRefresh)
		if len(catalog) > 0 {
			registryItems = lookupRegistryForProvider(cfg.ID, catalog)
			registrySource = src
			registrySynced = ts
			richByID = buildRegistryLookupMap(catalog)
		}
	}

	// Enrich direct API items with releaseDate/contextLen metadata when available
	if len(directItems) > 0 && len(richByID) > 0 {
		for i := range directItems {
			if rich, ok := richByID[directItems[i].ID]; ok {
				if directItems[i].ReleaseDate == "" {
					directItems[i].ReleaseDate = rich.ReleaseDate
					directItems[i].IsNew = rich.IsNew
				}
				if directItems[i].ContextLen == 0 {
					directItems[i].ContextLen = rich.ContextLen
				}
				if directItems[i].Name == "" {
					directItems[i].Name = rich.Name
				}
			}
		}
	}

	presetItems := presetsToCatalogItems(cfg.PresetModels, richByID)

	// Combine results cleanly in priority order:
	// Direct provider API -> Local CLI detected -> Live Global Registry (newest first!) -> Built-in offline presets
	if len(directItems) > 0 {
		mergedItems := dedupeCatalogItems(cliItems, directItems, registryItems, presetItems)
		ids := catalogIDs(mergedItems)
		m.cachePulledModels(cfg.ID, ids)
		return ModelsResult{
			OK:           true,
			Live:         true,
			Source:       "remote-api",
			Models:       ids,
			ModelDetails: mergedItems,
			SyncedAt:     formatSyncTime(time.Now()),
			Message:      fmt.Sprintf("已直连服务端 /models 实时拉取 %d 个模型（共 %d 个可选）", len(directItems), len(ids)),
		}
	}

	if len(registryItems) > 0 {
		mergedItems := dedupeCatalogItems(cliItems, registryItems, presetItems)
		ids := catalogIDs(mergedItems)
		m.cachePulledModels(cfg.ID, ids)
		srcLabel := "models.dev 实时模型库"
		if registrySource == "openrouter" {
			srcLabel = "OpenRouter 实时模型库"
		}
		return ModelsResult{
			OK:           true,
			Live:         true,
			Source:       registrySource,
			Models:       ids,
			ModelDetails: mergedItems,
			SyncedAt:     formatSyncTime(registrySynced),
			Message:      fmt.Sprintf("已从 %s 自动拉取 %d 个最新模型（按发布日期倒序，共 %d 个）", srcLabel, len(registryItems), len(ids)),
		}
	}

	// Tier 4: Offline fallback (no network reachable)
	mergedItems := dedupeCatalogItems(cliItems, presetItems)
	ids := catalogIDs(mergedItems)
	msg := fmt.Sprintf("离线兜底目录 %d 个模型（联网点击「拉取」即可实时同步最新模型）", len(ids))
	if lastErrMsg != "" {
		msg = fmt.Sprintf("暂未连通远端接口 (%s)，已展示 %d 个最新内置模型并支持手动输入任意模型 ID", lastErrMsg, len(ids))
	}
	return ModelsResult{
		OK:           true,
		Live:         false,
		Source:       "preset-catalog",
		Models:       ids,
		ModelDetails: mergedItems,
		Message:      msg,
	}
}
