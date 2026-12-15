package daemon

import (
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/protocol"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/state"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/version"
)

// handle is the only entry point a request has: parse, validate, and — for the two
// mutating methods — persist before acknowledging. Everything a refused request
// touches is nothing.
func (d *Daemon) handle(client *connection, line []byte) *protocol.Response {
	request, problem := protocol.Parse(line)
	if problem != nil {
		id := ""
		if request != nil {
			id = request.ID
		}
		return refused(id, problem)
	}
	source := protocol.SourceOf(request.Source)

	switch request.Method {
	case protocol.MethodGetState:
		return accepted(request, d.view())

	case protocol.MethodStatus:
		return accepted(request, d.statusResult())

	case protocol.MethodSetTheme:
		var params protocol.SetThemeParams
		if problem := request.DecodeParams(&params); problem != nil {
			return refused(request.ID, problem)
		}
		if params.Flavor == nil && params.Accent == nil && params.SquareUI == nil && params.Typography == nil {
			return refused(request.ID, protocol.Errorf(protocol.CodeInvalidParams,
				"set-theme needs at least one of flavor, accent, squareUI, typography"))
		}
		view, problem := d.mutate(source, func(next *state.State) *protocol.Error {
			if params.Flavor != nil {
				if !d.options.Vocabulary.HasFlavor(*params.Flavor) {
					return protocol.Errorf(protocol.CodeUnknownFlavor, "unknown flavor %q; expected one of %v",
						*params.Flavor, d.options.Vocabulary.Flavors())
				}
				next.Theme.Flavor = *params.Flavor
			}
			if params.Accent != nil {
				if !d.options.Vocabulary.IsAccent(*params.Accent) {
					return protocol.Errorf(protocol.CodeUnknownAccent, "unknown accent %q; expected one of %d selectable accents",
						*params.Accent, len(d.options.Vocabulary.Accents()))
				}
				next.Theme.Accent = *params.Accent
			}
			if params.SquareUI != nil {
				next.UI.SquareUI = *params.SquareUI
			}
			if params.Typography != nil {
				next.UI.Typography = *params.Typography
			}
			return nil
		})
		if problem != nil {
			return refused(request.ID, problem)
		}
		return accepted(request, view)

	case protocol.MethodExcludeDomain, protocol.MethodIncludeDomain:
		var params protocol.DomainParams
		if problem := request.DecodeParams(&params); problem != nil {
			return refused(request.ID, problem)
		}
		if !protocol.ValidDomain(params.Domain) {
			return refused(request.ID, protocol.Errorf(protocol.CodeNotADomain,
				"not a lowercase DNS name of at most 253 bytes: %q", params.Domain))
		}
		exclude := request.Method == protocol.MethodExcludeDomain
		view, problem := d.mutate(source, func(next *state.State) *protocol.Error {
			if !exclude {
				next.Exclusions = state.Without(next.Exclusions, params.Domain)
				return nil
			}
			if state.Contains(next.Exclusions, params.Domain) {
				return nil
			}
			if len(next.Exclusions) >= protocol.MaxExclusions {
				return protocol.Errorf(protocol.CodeInternal, "at most %d exclusions are supported", protocol.MaxExclusions)
			}
			next.Exclusions = state.NormalizeExclusions(append(next.Exclusions, params.Domain))
			return nil
		})
		if problem != nil {
			return refused(request.ID, problem)
		}
		return accepted(request, protocol.ExclusionsResult{
			Generation: view.Generation,
			Revision:   view.Revision,
			Exclusions: view.State.Exclusions,
		})

	case protocol.MethodSubscribe:
		var params protocol.SubscribeParams
		if problem := request.DecodeParams(&params); problem != nil {
			return refused(request.ID, problem)
		}
		role := params.Role
		if role != protocol.SourceHost && role != protocol.SourceCLI {
			role = "unset"
		}
		client.mu.Lock()
		client.subscribed = true
		client.role = role
		client.profile = truncate(params.Profile, protocol.MaxProfileLen)
		client.mu.Unlock()

		view := d.view()
		resynced := params.Since == nil || *params.Since != view.Revision
		return accepted(request, protocol.SubscribeResult{StateView: view, Resynced: resynced, Role: role})
	}

	return refused(request.ID, protocol.Errorf(protocol.CodeUnknownMethod,
		"unknown method %q; this daemon implements %v", request.Method, protocol.Methods()))
}

// broadcast pushes the current state to every subscriber. It is used when the state
// itself did not change but the policy did (a reload), so the browser and the terminal
// keep the same view of what may be themed.
func (d *Daemon) broadcast(selection state.State, source string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	event := &protocol.Event{
		Version:   protocol.Version,
		Event:     protocol.EventState,
		Source:    source,
		StateView: d.viewLocked(selection),
	}
	for client := range d.clients {
		if subscribed, _, _ := client.subscription(); subscribed {
			client.push(event)
		}
	}
}

// mutate is the only path that changes state: validate the whole patch against a
// copy, persist the copy with a bumped revision, and only then tell the subscribers.
// A failed write is an error and no revision happens.
func (d *Daemon) mutate(source string, apply func(*state.State) *protocol.Error) (protocol.StateView, *protocol.Error) {
	d.mu.Lock()
	defer d.mu.Unlock()

	next := d.selection.Clone()
	if problem := apply(&next); problem != nil {
		return protocol.StateView{}, problem
	}
	next.Revision = d.selection.Revision + 1
	next.UpdatedAt = state.Now()
	next.UpdatedBy = source
	if err := d.store.Save(next); err != nil {
		d.logger.Error("cannot persist the state; refusing the change", "error", err, "path", d.store.Path())
		return protocol.StateView{}, protocol.Errorf(protocol.CodeInternal, "the state could not be persisted; nothing changed")
	}
	d.selection = next
	view := d.viewLocked(next)
	event := &protocol.Event{
		Version:   protocol.Version,
		Event:     protocol.EventState,
		Source:    source,
		StateView: view,
	}
	for client := range d.clients {
		if subscribed, _, _ := client.subscription(); subscribed {
			client.push(event)
		}
	}
	d.logger.Info("state changed",
		"revision", next.Revision,
		"flavor", next.Theme.Flavor,
		"accent", next.Theme.Accent,
		"squareUI", next.UI.SquareUI,
		"typography", next.UI.Typography,
		"exclusions", len(next.Exclusions),
		"source", source,
	)
	return view, nil
}

// view is the current selection plus the effective policy, as one immutable snapshot.
func (d *Daemon) view() protocol.StateView {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.viewLocked(d.selection)
}

func (d *Daemon) viewLocked(selection state.State) protocol.StateView {
	snapshot := selection.Clone()
	policy := *d.policy
	return protocol.StateView{Generation: snapshot.Generation, Revision: snapshot.Revision, State: &snapshot, Policy: &policy}
}

func (d *Daemon) statusResult() protocol.StatusResult {
	d.mu.Lock()
	selection := d.selection
	clients := len(d.clients)
	subscribers := 0
	for client := range d.clients {
		if subscribed, _, _ := client.subscription(); subscribed {
			subscribers++
		}
	}
	policy := d.options.Config
	d.mu.Unlock()

	return protocol.StatusResult{
		Daemon:          "catpuccin-stylusd",
		Version:         version.Version,
		Build:           version.Build(),
		Protocol:        protocol.Version,
		Generation:      selection.Generation,
		Revision:        selection.Revision,
		UpdatedAt:       selection.UpdatedAt,
		UpdatedBy:       selection.UpdatedBy,
		Clients:         clients,
		Subscribers:     subscribers,
		MaxClients:      policy.MaxClients,
		UptimeMs:        time.Since(d.started).Milliseconds(),
		Socket:          d.socket,
		SocketActivated: d.activated,
		StateFile:       d.store.Path(),
		ConfigFile:      d.options.Paths.Config,
		ConfigLoaded:    d.options.ConfigLoaded,
		LogLevel:        policy.LogLevel,
		IdleExitMs:      int(d.options.IdleExit / time.Millisecond),
		Flavors:         d.options.Vocabulary.Flavors(),
		Accents:         d.options.Vocabulary.Accents(),
	}
}

func accepted(request *protocol.Request, result any) *protocol.Response {
	return &protocol.Response{Version: protocol.Version, ID: request.ID, OK: true, Result: result}
}

func refused(id string, problem *protocol.Error) *protocol.Response {
	return &protocol.Response{Version: protocol.Version, ID: protocol.SafeID(id), OK: false, Error: problem}
}

func truncate(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return value[:limit]
}
