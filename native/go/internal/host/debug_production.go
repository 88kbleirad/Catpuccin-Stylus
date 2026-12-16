//go:build production

package host

import "context"

// Release builds cannot enable the harness bridge through flags or the environment.
const debugAvailable = false

func (h *Host) serveDebug(context.Context) {}
