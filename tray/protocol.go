package main

import (
	"bufio"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
)

// The version of backend/protocol.js.
const protocolVersion = 1

type request struct {
	ID     int            `json:"id"`
	Method string         `json:"method"`
	Params map[string]any `json:"params"`
}

type message struct {
	ID     *int            `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *callError      `json:"error"`
	Event  string          `json:"event"`
	Params json.RawMessage `json:"params"`
}

type callError struct {
	Message string `json:"message"`
	Code    string `json:"code"`
}

type helloResult struct {
	Proof string `json:"proof"`
}

func proofOf(token, text string) string {
	mac := hmac.New(sha256.New, []byte(token))
	mac.Write([]byte(text))
	return hex.EncodeToString(mac.Sum(nil))
}

// A connection to the backend as a tray. Answers and events come in the order of the stream, to `onEvent` and to
// the `onAnswer` of the call.
type connection struct {
	mu      sync.Mutex
	writer  io.Writer
	reader  *bufio.Reader
	nextID  int
	waiting map[int]func(json.RawMessage, *callError)
}

func openConnection(stream io.ReadWriter, token string) (*connection, error) {
	nonceBytes := make([]byte, 32)
	if _, err := rand.Read(nonceBytes); err != nil {
		return nil, err
	}
	nonce := hex.EncodeToString(nonceBytes)
	conn := &connection{writer: stream, reader: bufio.NewReaderSize(stream, 64*1024), nextID: 1, waiting: map[int]func(json.RawMessage, *callError){}}
	params := map[string]any{"nonce": nonce, "proof": proofOf(token, "ui:"+nonce), "protocol": protocolVersion, "kind": "tray"}
	if err := conn.write(request{ID: 0, Method: "hello", Params: params}); err != nil {
		return nil, err
	}
	answer, err := conn.read()
	if err != nil {
		return nil, err
	}
	if answer.Error != nil {
		return nil, fmt.Errorf("vom Backend abgelehnt: %s", answer.Error.Message)
	}
	var result helloResult
	if err := json.Unmarshal(answer.Result, &result); err != nil {
		return nil, err
	}
	if !hmac.Equal([]byte(result.Proof), []byte(proofOf(token, "backend:"+nonce))) {
		return nil, errors.New("das Backend kennt das Token nicht")
	}
	return conn, nil
}

func (conn *connection) write(msg request) error {
	line, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	_, err = conn.writer.Write(append(line, '\n'))
	return err
}

func (conn *connection) read() (message, error) {
	line, err := conn.reader.ReadBytes('\n')
	if err != nil {
		return message{}, err
	}
	var msg message
	err = json.Unmarshal(line, &msg)
	return msg, err
}

func (conn *connection) call(method string, onAnswer func(json.RawMessage, *callError)) error {
	conn.mu.Lock()
	id := conn.nextID
	conn.nextID++
	conn.waiting[id] = onAnswer
	conn.mu.Unlock()
	return conn.write(request{ID: id, Method: method, Params: map[string]any{}})
}

// Returns when the backend has gone.
func (conn *connection) serve(onEvent func(string, json.RawMessage)) error {
	for {
		msg, err := conn.read()
		if err != nil {
			return err
		}
		if msg.Event != "" {
			onEvent(msg.Event, msg.Params)
			continue
		}
		if msg.ID == nil {
			continue
		}
		conn.mu.Lock()
		onAnswer := conn.waiting[*msg.ID]
		delete(conn.waiting, *msg.ID)
		conn.mu.Unlock()
		if onAnswer != nil {
			onAnswer(msg.Result, msg.Error)
		}
	}
}
