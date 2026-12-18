package arena

import (
	"math"
	"strings"
	"sync"
	"time"

	"cosmodex/battle-arena/internal/types"
)

var allowedLanguages = map[string]bool{
	"python":     true,
	"javascript": true,
	"java":       true,
	"cpp":        true,
	"any":        true,
}

func NormalizeLanguage(raw string) (string, bool) {
	lang := strings.ToLower(strings.TrimSpace(raw))
	if lang == "" {
		return "any", true
	}
	return lang, allowedLanguages[lang]
}

type QueueEntry struct {
	UserID   string
	Username string
	Avatar   *string
	Elo      int
	Language string
	EventID  string // "" = Global Arena, UUID = isolated Event Arena
	JoinedAt time.Time
}

type MatchedPair struct {
	Player1  QueueEntry
	Player2  QueueEntry
	Language string // specific language or "any"
	EventID  string
}

type Matchmaker struct {
	mu      sync.Mutex
	entries map[string]*QueueEntry
	order   []string
}

func NewMatchmaker() *Matchmaker {
	return &Matchmaker{
		entries: make(map[string]*QueueEntry),
	}
}

func (m *Matchmaker) Join(entry QueueEntry) int {
	m.mu.Lock()
	defer m.mu.Unlock()

	if entry.JoinedAt.IsZero() {
		entry.JoinedAt = time.Now()
	}
	if _, exists := m.entries[entry.UserID]; !exists {
		m.order = append(m.order, entry.UserID)
	}
	copyEntry := entry
	m.entries[entry.UserID] = &copyEntry

	return m.countScopeLocked(entry.EventID)
}

func (m *Matchmaker) Leave(userID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()

	if _, ok := m.entries[userID]; !ok {
		return false
	}
	delete(m.entries, userID)
	filtered := m.order[:0]
	for _, uid := range m.order {
		if uid != userID {
			filtered = append(filtered, uid)
		}
	}
	m.order = filtered
	return true
}

func (m *Matchmaker) IsQueued(userID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, ok := m.entries[userID]
	return ok
}

func (m *Matchmaker) Status(userID, eventID string) types.QueueStatusEvent {
	m.mu.Lock()
	defer m.mu.Unlock()

	byLang := map[string]int{
		"python":     0,
		"javascript": 0,
		"java":       0,
		"cpp":        0,
		"any":        0,
	}
	total := 0
	for _, e := range m.entries {
		if e.EventID != eventID {
			continue
		}
		total++
		byLang[e.Language]++
	}

	userStatus := "idle"
	if entry, ok := m.entries[userID]; ok && entry.EventID == eventID {
		userStatus = "queuing"
	}

	return types.QueueStatusEvent{
		Status:           userStatus,
		DebugQueueLength: total,
		DebugByLanguage:  byLang,
		CodeQueueLength:  0,
		McqQueueLength:   0,
		TotalInQueue:     total,
	}
}

func (m *Matchmaker) countScopeLocked(eventID string) int {
	n := 0
	for _, e := range m.entries {
		if e.EventID == eventID {
			n++
		}
	}
	return n
}

func resolvePairLanguage(langA, langB string) (string, bool) {
	if langA == langB {
		return langA, true
	}
	if langA == "any" {
		return langB, true
	}
	if langB == "any" {
		return langA, true
	}
	return "", false
}

func canPairEntries(a, b *QueueEntry, now time.Time) (string, bool) {
	if a.UserID == b.UserID || a.EventID != b.EventID {
		return "", false
	}

	lang, ok := resolvePairLanguage(a.Language, b.Language)
	if !ok {
		return "", false
	}

	// Event battles skip ELO band gating so registered participants match quickly.
	if a.EventID != "" {
		return lang, true
	}

	waitA := now.Sub(a.JoinedAt).Seconds()
	waitB := now.Sub(b.JoinedAt).Seconds()
	maxWait := math.Max(waitA, waitB)

	diff := math.Abs(float64(a.Elo - b.Elo))
	switch {
	case maxWait < 10:
		return lang, diff <= 150
	case maxWait < 25:
		return lang, diff <= 300
	default:
		return lang, true
	}
}

// MatchSweep scans the queue in FIFO order and returns all newly paired matches.
func (m *Matchmaker) MatchSweep(now time.Time) []MatchedPair {
	m.mu.Lock()
	defer m.mu.Unlock()

	if len(m.order) < 2 {
		return nil
	}

	matched := make(map[string]bool)
	var pairs []MatchedPair

	for i := 0; i < len(m.order); i++ {
		uidA := m.order[i]
		if matched[uidA] {
			continue
		}
		entryA := m.entries[uidA]
		if entryA == nil {
			continue
		}

		for j := i + 1; j < len(m.order); j++ {
			uidB := m.order[j]
			if matched[uidB] {
				continue
			}
			entryB := m.entries[uidB]
			if entryB == nil {
				continue
			}

			if lang, ok := canPairEntries(entryA, entryB, now); ok {
				matched[uidA] = true
				matched[uidB] = true
				pairs = append(pairs, MatchedPair{
					Player1:  *entryA,
					Player2:  *entryB,
					Language: lang,
					EventID:  entryA.EventID,
				})
				break
			}
		}
	}

	if len(matched) > 0 {
		remaining := m.order[:0]
		for _, uid := range m.order {
			if matched[uid] {
				delete(m.entries, uid)
			} else {
				remaining = append(remaining, uid)
			}
		}
		m.order = remaining
	}

	return pairs
}
