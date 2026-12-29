// The official kustomize command without web access: the preview only uses files of the source.
package main

import (
	"errors"
	"net/http"
	"os"

	"sigs.k8s.io/kustomize/kustomize/v5/commands"
)

type offline struct{}

func (offline) RoundTrip(*http.Request) (*http.Response, error) {
	return nil, errors.New("Gyre does not fetch remote files")
}

func main() {
	// Kustomize sends all its requests through this transport.
	http.DefaultTransport = offline{}
	if err := commands.NewDefaultCommand().Execute(); err != nil {
		os.Exit(1)
	}
}
