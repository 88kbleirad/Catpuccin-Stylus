package client

import (
	"context"
	"log/slog"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/protocol"
)

// WatchOptions configures a long-lived subscription.
type WatchOptions struct {
	Socket  string
	Source  string
	Role    string
	Profile string
	Logger  *slog.Logger
	// Backoff is the first retry delay and MaxBackoff the cap: the same schedule the
	// Phase 13 host used, which a live test measured as 1 s growing to at most 15 s.
	Backoff    time.Duration
	MaxBackoff time.Duration
}

// Watcher keeps one subscription alive across daemon restarts and idle exits.
type Watcher struct {
	options WatchOptions
	logger  *slog.Logger
}

func NewWatcher(options WatchOptions) *Watcher {
	if options.Backoff <= 0 {
		options.Backoff = time.Second
	}
	if options.MaxBackoff <= 0 {
		options.MaxBackoff = 15 * time.Second
	}
	if options.Logger == nil {
		options.Logger = slog.Default()
	}
	if options.Source == "" {
		options.Source = protocol.SourceCLI
	}
	return &Watcher{options: options, logger: options.Logger}
}

// Watch calls onState with the state to apply: once per (re)connection, where resynced
// says whether the caller must re-apply everything, and once per change afterwards. It
// returns when ctx is done — a reconnect is never treated as fatal, because a daemon
// that exited on its idle window is the normal case, not a failure.
func (w *Watcher) Watch(ctx context.Context, onState func(view protocol.StateView, resynced bool, source string)) error {
	delay := w.options.Backoff
	var since *uint64

	for ctx.Err() == nil {
		connection, err := Dial(ctx, Options{Socket: w.options.Socket, Source: w.options.Source, Logger: w.logger})
		if err != nil {
			if !w.wait(ctx, delay) {
				return nil
			}
			delay = next(delay, w.options.MaxBackoff)
			continue
		}

		result, err := connection.Subscribe(ctx, protocol.SubscribeParams{
			Since:   since,
			Role:    w.options.Role,
			Profile: w.options.Profile,
		})
		if err != nil {
			connection.Close()
			if ctx.Err() != nil {
				return nil
			}
			w.logger.Debug("subscribe failed; retrying", "error", err, "in", delay)
			if !w.wait(ctx, delay) {
				return nil
			}
			delay = next(delay, w.options.MaxBackoff)
			continue
		}

		delay = w.options.Backoff
		revision := result.Revision
		since = &revision
		source := ""
		if result.State != nil {
			source = result.State.UpdatedBy
		}
		onState(result.StateView, result.Resynced, source)

		for event := range connection.Events() {
			applied := event.Revision
			since = &applied
			onState(event.StateView, false, event.Source)
		}
		connection.Close()
		if ctx.Err() != nil {
			return nil
		}
		w.logger.Debug("the daemon closed the subscription; reconnecting", "in", delay)
		if !w.wait(ctx, delay) {
			return nil
		}
		delay = next(delay, w.options.MaxBackoff)
	}
	return nil
}

// wait sleeps unless the caller is already done; it reports whether to continue.
func (w *Watcher) wait(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func next(delay, cap time.Duration) time.Duration {
	delay *= 2
	if delay > cap {
		return cap
	}
	return delay
}
