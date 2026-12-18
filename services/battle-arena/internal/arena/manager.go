package arena

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"cosmodex/battle-arena/internal/db"
	dbgexec "cosmodex/battle-arena/internal/exec"
	"cosmodex/battle-arena/internal/types"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/redis/go-redis/v9"
)

const (
	wsWriteWait  = 10 * time.Second
	wsPongWait   = 60 * time.Second
	wsPingPeriod = 25 * time.Second
	wsMaxMsgSize = 128 * 1024
)

type clientConn struct {
	userID   string
	username string
	ws       *websocket.Conn
	sendCh   chan []byte
	closeOnce sync.Once
}

func newClientConn(userID, username string, ws *websocket.Conn) *clientConn {
	return &clientConn{
		userID:   userID,
		username: username,
		ws:       ws,
		sendCh:   make(chan []byte, 64),
	}
}

func (c *clientConn) close() {
	c.closeOnce.Do(func() {
		close(c.sendCh)
		_ = c.ws.Close()
	})
}

type Manager struct {
	problems   *db.ProblemRepo
	matches    *db.MatchRepo
	debugSvc   *dbgexec.DebugService
	redis      *redis.Client
	queue      *Matchmaker
	timing     RoomTiming

	mu         sync.RWMutex
	conns      map[string]*clientConn
	rooms      map[string]*DebugRoom
	userRooms  map[string]string
	stopCh     chan struct{}
}

func NewManager(problems *db.ProblemRepo, matches *db.MatchRepo, debugSvc *dbgexec.DebugService, rdb *redis.Client, timing RoomTiming) *Manager {
	m := &Manager{
		problems:  problems,
		matches:   matches,
		debugSvc:  debugSvc,
		redis:     rdb,
		queue:     NewMatchmaker(),
		timing:    timing,
		conns:     make(map[string]*clientConn),
		rooms:     make(map[string]*DebugRoom),
		userRooms: make(map[string]string),
		stopCh:    make(chan struct{}),
	}
	go m.matchLoop()
	return m
}

func (m *Manager) Shutdown() {
	select {
	case <-m.stopCh:
	default:
		close(m.stopCh)
	}

	m.mu.RLock()
	conns := make([]*clientConn, 0, len(m.conns))
	for _, c := range m.conns {
		conns = append(conns, c)
	}
	m.mu.RUnlock()

	for _, c := range conns {
		c.close()
	}
}

func (m *Manager) ServeWS(w http.ResponseWriter, r *http.Request, userID, username string) {
	upgrader := websocket.Upgrader{
		ReadBufferSize:  4096,
		WriteBufferSize: 4096,
		CheckOrigin:     func(_ *http.Request) bool { return true },
	}

	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("[ws] upgrade failed for %s: %v", userID, err)
		return
	}

	conn := newClientConn(userID, username, ws)

	m.mu.Lock()
	oldConn := m.conns[userID]
	m.conns[userID] = conn
	m.mu.Unlock()

	if oldConn != nil {
		oldConn.close()
	}

	go m.writePump(conn)
	go m.readPump(conn)
}

func (m *Manager) writePump(c *clientConn) {
	ticker := time.NewTicker(wsPingPeriod)
	defer func() {
		ticker.Stop()
		c.close()
	}()

	for {
		select {
		case msg, ok := <-c.sendCh:
			_ = c.ws.SetWriteDeadline(time.Now().Add(wsWriteWait))
			if !ok {
				_ = c.ws.WriteMessage(websocket.CloseMessage, []byte{})
				return
			}
			if err := c.ws.WriteMessage(websocket.TextMessage, msg); err != nil {
				return
			}
		case <-ticker.C:
			_ = c.ws.SetWriteDeadline(time.Now().Add(wsWriteWait))
			if err := c.ws.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

func (m *Manager) readPump(c *clientConn) {
	defer m.handleSocketClosed(c)

	c.ws.SetReadLimit(wsMaxMsgSize)
	_ = c.ws.SetReadDeadline(time.Now().Add(wsPongWait))
	c.ws.SetPongHandler(func(string) error {
		_ = c.ws.SetReadDeadline(time.Now().Add(wsPongWait))
		return nil
	})

	for {
		_, raw, err := c.ws.ReadMessage()
		if err != nil {
			break
		}
		var frame types.InboundWSMessage
		if err := json.Unmarshal(raw, &frame); err != nil {
			m.SendToUser(c.userID, "error", map[string]string{"message": "invalid frame format"})
			continue
		}
		m.dispatchEvent(c.userID, frame.Event, frame.Data)
	}
}

func (m *Manager) handleSocketClosed(c *clientConn) {
	m.mu.Lock()
	current := m.conns[c.userID]
	if current != c {
		m.mu.Unlock()
		c.close()
		return
	}
	delete(m.conns, c.userID)
	roomID := m.userRooms[c.userID]
	room := m.rooms[roomID]
	m.mu.Unlock()

	m.queue.Leave(c.userID)
	if room != nil {
		room.HandleDisconnect(c.userID)
	}
	c.close()
}

func (m *Manager) SendToUser(userID string, event string, data any) {
	m.mu.RLock()
	conn := m.conns[userID]
	m.mu.RUnlock()
	if conn == nil {
		return
	}

	payload, err := json.Marshal(types.WSMessage{Event: event, Data: data})
	if err != nil {
		return
	}

	select {
	case conn.sendCh <- payload:
	default:
		log.Printf("[ws] send buffer full for %s, dropping frame %s", userID, event)
	}
}

func (m *Manager) SaveDraft(ctx context.Context, roomID, userID, code string) {
	if m.redis == nil {
		return
	}
	_ = m.redis.Set(ctx, "debug:draft:"+roomID+":"+userID, code, 15*time.Minute).Err()
}

func (m *Manager) LoadDraft(ctx context.Context, roomID, userID string) string {
	if m.redis == nil {
		return ""
	}
	val, err := m.redis.Get(ctx, "debug:draft:"+roomID+":"+userID).Result()
	if err != nil {
		return ""
	}
	return val
}

func (m *Manager) ClearDrafts(ctx context.Context, roomID string, userIDs ...string) {
	if m.redis == nil || len(userIDs) == 0 {
		return
	}
	keys := make([]string, 0, len(userIDs))
	for _, uid := range userIDs {
		keys = append(keys, "debug:draft:"+roomID+":"+uid)
	}
	_ = m.redis.Del(ctx, keys...).Err()
}

func (m *Manager) OnRoomClosed(roomID string, userIDs ...string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.rooms, roomID)
	for _, uid := range userIDs {
		if m.userRooms[uid] == roomID {
			delete(m.userRooms, uid)
		}
	}
}

func (m *Manager) dispatchEvent(userID, event string, rawData json.RawMessage) {
	switch event {
	case "join_queue":
		var p types.JoinQueuePayload
		_ = json.Unmarshal(rawData, &p)
		m.handleJoinQueue(userID, p)

	case "leave_queue":
		if m.queue.Leave(userID) {
			m.SendToUser(userID, "queue_left", map[string]string{"mode": "debug"})
		}

	case "queue_status":
		var p types.QueueStatusPayload
		_ = json.Unmarshal(rawData, &p)
		eventID := strings.ToLower(strings.TrimSpace(p.EventID))
		m.SendToUser(userID, "queue_status", m.queue.Status(userID, eventID))

	case "join_room":
		var p types.RoomOnlyPayload
		_ = json.Unmarshal(rawData, &p)
		m.handleJoinRoom(userID, strings.TrimSpace(p.RoomID))

	case "match_ready":
		var p types.RoomOnlyPayload
		_ = json.Unmarshal(rawData, &p)
		if room := m.resolveRoom(userID, p.RoomID); room != nil {
			room.MarkReady(userID)
		} else {
			m.SendToUser(userID, "error", map[string]string{"message": "room does not exist or has expired"})
		}

	case "leave_match":
		var p types.RoomOnlyPayload
		_ = json.Unmarshal(rawData, &p)
		if room := m.resolveRoom(userID, p.RoomID); room != nil {
			room.HandleLeave(userID)
		}

	case "auto_save_draft":
		var p types.AutoSaveDraftPayload
		_ = json.Unmarshal(rawData, &p)
		if room := m.resolveRoom(userID, p.RoomID); room != nil {
			room.AutoSaveDraft(userID, p.Code)
		}

	case "run_code":
		var p types.RoomExecutePayload
		_ = json.Unmarshal(rawData, &p)
		if room := m.resolveRoom(userID, p.RoomID); room != nil {
			go room.HandleRun(context.Background(), userID, p.Code)
		} else {
			m.SendToUser(userID, "error", map[string]string{"message": "room does not exist or has expired"})
		}

	case "submit_code":
		var p types.RoomExecutePayload
		_ = json.Unmarshal(rawData, &p)
		if room := m.resolveRoom(userID, p.RoomID); room != nil {
			go room.HandleSubmit(context.Background(), userID, p.Code)
		} else {
			m.SendToUser(userID, "error", map[string]string{"message": "room does not exist or has expired"})
		}

	default:
		m.SendToUser(userID, "error", map[string]string{"message": "unknown battle event: " + event})
	}
}

func (m *Manager) resolveRoom(userID, explicitRoomID string) *DebugRoom {
	rid := strings.TrimSpace(explicitRoomID)
	m.mu.RLock()
	defer m.mu.RUnlock()
	if rid != "" {
		return m.rooms[rid]
	}
	if mapped, ok := m.userRooms[userID]; ok {
		return m.rooms[mapped]
	}
	return nil
}

func (m *Manager) handleJoinRoom(userID, roomID string) {
	room := m.resolveRoom(userID, roomID)
	if room == nil {
		m.SendToUser(userID, "error", map[string]string{"message": "room does not exist or has expired"})
		return
	}
	room.JoinRoom(userID)
}

func (m *Manager) handleJoinQueue(userID string, p types.JoinQueuePayload) {
	mode := strings.ToLower(strings.TrimSpace(p.Mode))
	if mode != "debug" {
		m.SendToUser(userID, "error", map[string]string{"message": "Only debug mode is enabled on this battle-arena instance"})
		return
	}

	lang, ok := NormalizeLanguage(p.Language)
	if !ok {
		m.SendToUser(userID, "error", map[string]string{"message": "Unsupported debug language: " + p.Language})
		return
	}

	m.mu.RLock()
	existingRoomID := m.userRooms[userID]
	existingRoom := m.rooms[existingRoomID]
	m.mu.RUnlock()
	if existingRoom != nil {
		m.SendToUser(userID, "error", map[string]string{"message": "You are already in an active match"})
		return
	}

	eventID := strings.ToLower(strings.TrimSpace(p.EventID))
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if eventID != "" {
		if _, err := uuid.Parse(eventID); err != nil {
			m.SendToUser(userID, "error", map[string]string{"message": "Invalid eventId format"})
			return
		}
		if err := m.matches.IsUserRegisteredForEvent(ctx, eventID, userID); err != nil {
			m.SendToUser(userID, "error", map[string]string{"message": err.Error()})
			return
		}
	}

	profile, err := m.matches.GetUserDebugProfile(ctx, userID)
	if err != nil || profile == nil {
		m.SendToUser(userID, "error", map[string]string{"message": "Unable to load player battle profile"})
		return
	}

	size := m.queue.Join(QueueEntry{
		UserID:   userID,
		Username: profile.Username,
		Avatar:   profile.Avatar,
		Elo:      profile.DebugElo,
		Language: lang,
		EventID:  eventID,
		JoinedAt: time.Now(),
	})

	m.SendToUser(userID, "queue_joined", types.QueueJoinedEvent{
		Mode:     "debug",
		Language: lang,
		Size:     size,
	})
}

func (m *Manager) matchLoop() {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-m.stopCh:
			return
		case now := <-ticker.C:
			pairs := m.queue.MatchSweep(now)
			for _, pair := range pairs {
				m.provisionPair(pair)
			}
		}
	}
}

func (m *Manager) checkPairConnectedLocked(pair MatchedPair) (p1Online bool, p2Online bool) {
	return m.conns[pair.Player1.UserID] != nil, m.conns[pair.Player2.UserID] != nil
}

func (m *Manager) requeueSurvivorLocked(pair MatchedPair, p1Online, p2Online bool) {
	if p1Online && !p2Online {
		m.queue.Join(pair.Player1)
	} else if p2Online && !p1Online {
		m.queue.Join(pair.Player2)
	}
}

func (m *Manager) provisionPair(pair MatchedPair) {
	m.mu.RLock()
	p1Online, p2Online := m.checkPairConnectedLocked(pair)
	m.mu.RUnlock()
	if !p1Online || !p2Online {
		m.requeueSurvivorLocked(pair, p1Online, p2Online)
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	problem, err := m.problems.PickDebugProblem(ctx, pair.Language)
	cancel()
	if err != nil || problem == nil {
		log.Printf("[matchmaker] failed picking debug problem for language=%s: %v", pair.Language, err)
		m.SendToUser(pair.Player1.UserID, "error", map[string]string{"message": "No active debug problem available for selected language"})
		m.SendToUser(pair.Player2.UserID, "error", map[string]string{"message": "No active debug problem available for selected language"})
		return
	}

	roomID := uuid.NewString()
	room := NewDebugRoom(RoomInitParams{
		RoomID:  roomID,
		Pair:    pair,
		Problem: problem,
		Timing:  m.timing,
		Exec:    m.debugSvc,
		Store:   m.matches,
		Sink:    m,
		Redis:   m.redis,
	})

	m.mu.Lock()
	p1Online, p2Online = m.checkPairConnectedLocked(pair)
	if !p1Online || !p2Online {
		m.mu.Unlock()
		if room.ReadyTimer != nil {
			room.ReadyTimer.Stop()
		}
		m.requeueSurvivorLocked(pair, p1Online, p2Online)
		return
	}
	m.rooms[roomID] = room
	m.userRooms[pair.Player1.UserID] = roomID
	m.userRooms[pair.Player2.UserID] = roomID
	m.mu.Unlock()

	var evPtr *string
	if pair.EventID != "" {
		ev := pair.EventID
		evPtr = &ev
	}

	m.SendToUser(pair.Player1.UserID, "match_found", types.MatchFoundEvent{
		RoomID:           roomID,
		OpponentID:       pair.Player2.UserID,
		OpponentUsername: pair.Player2.Username,
		OpponentElo:      pair.Player2.Elo,
		OpponentAvatar:   pair.Player2.Avatar,
		Mode:             "debug",
		Language:         room.Language,
		EventID:          evPtr,
	})
	m.SendToUser(pair.Player2.UserID, "match_found", types.MatchFoundEvent{
		RoomID:           roomID,
		OpponentID:       pair.Player1.UserID,
		OpponentUsername: pair.Player1.Username,
		OpponentElo:      pair.Player1.Elo,
		OpponentAvatar:   pair.Player1.Avatar,
		Mode:             "debug",
		Language:         room.Language,
		EventID:          evPtr,
	})
	log.Printf("[matchmaker] match_found room=%s lang=%s p1=%s p2=%s", roomID, room.Language, pair.Player1.UserID, pair.Player2.UserID)
}
