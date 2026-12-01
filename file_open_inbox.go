package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

// FileOpenRequest is one shell-open request. IDs are opaque and unique for the
// life of the process; opening the same path again is a distinct request.
type FileOpenRequest struct {
	ID   string `json:"id"`
	Path string `json:"path"`
}

type fileOpenInbox struct {
	mu      sync.Mutex
	nextID  uint64
	pending []FileOpenRequest
}

func (i *fileOpenInbox) enqueue(paths []string) {
	i.mu.Lock()
	defer i.mu.Unlock()
	for _, path := range paths {
		i.nextID++
		i.pending = append(i.pending, FileOpenRequest{ID: strconv.FormatUint(i.nextID, 10), Path: path})
	}
}

func (i *fileOpenInbox) peek() *FileOpenRequest {
	i.mu.Lock()
	defer i.mu.Unlock()
	if len(i.pending) == 0 {
		return nil
	}
	request := i.pending[0]
	return &request
}

func (i *fileOpenInbox) ack(id string) bool {
	i.mu.Lock()
	defer i.mu.Unlock()
	if len(i.pending) == 0 || i.pending[0].ID != id {
		return false
	}
	i.pending[0] = FileOpenRequest{}
	i.pending = i.pending[1:]
	if len(i.pending) == 0 {
		i.pending = nil
	}
	return true
}

// shellOpenPaths takes a complete argv. Resolve relative paths against the
// launching process's directory, never the receiver's current directory.
func shellOpenPaths(argv []string, workingDir string) []string {
	if len(argv) < 2 {
		return nil
	}
	var paths []string
	positional := false
	for _, arg := range argv[1:] {
		if !positional && arg == "--" {
			positional = true
			continue
		}
		if arg == "" || (!positional && strings.HasPrefix(arg, "-")) || !isImageFilePath(arg) {
			continue
		}
		path := filepath.Clean(arg)
		if !filepath.IsAbs(path) {
			if !filepath.IsLocal(path) && (filepath.VolumeName(path) != "" || os.IsPathSeparator(path[0])) {
				// Windows drive-relative or rooted on an unspecified drive.
				continue
			}
			if !filepath.IsAbs(workingDir) {
				continue
			}
			path = filepath.Join(workingDir, path)
		}
		if fi, err := os.Stat(path); err == nil && fi.Mode().IsRegular() {
			paths = append(paths, path)
		}
	}
	return paths
}
