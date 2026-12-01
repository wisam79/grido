package main

import (
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
)

func TestShellOpenPaths(t *testing.T) {
	launchDir := t.TempDir()
	otherDir := t.TempDir()
	write := func(dir, name string) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	executable := write(launchDir, "launcher.png") // argv[0] is not an input, even if it looks like one.
	relative := write(launchDir, "first image.PNG")
	absolute := write(otherDir, "second.jpg")
	dashed := write(launchDir, "-third.webp")
	_ = write(launchDir, "ignore.txt")
	if err := os.Mkdir(filepath.Join(launchDir, "folder.png"), 0o700); err != nil {
		t.Fatal(err)
	}
	argv := []string{executable, "--crash-relaunch", "first image.PNG", absolute, "-third.webp", "ignore.txt", "folder.png", "missing.jpg", "--", "-third.webp"}
	if got, want := shellOpenPaths(argv, launchDir), []string{relative, absolute, dashed}; !slices.Equal(got, want) {
		t.Fatalf("shellOpenPaths = %q, want %q", got, want)
	}
	if got := shellOpenPaths([]string{executable, "first image.PNG", absolute}, ""); !slices.Equal(got, []string{absolute}) {
		t.Fatalf("relative argument must not use the receiver's directory: %q", got)
	}
	if got := shellOpenPaths(nil, launchDir); len(got) != 0 {
		t.Fatalf("empty argv queued files: %q", got)
	}
}

func TestFileOpenInboxKeepsRequestsUntilMatchingAck(t *testing.T) {
	var app App
	app.fileOpenInbox.enqueue([]string{"first.png", "second.jpg"})
	app.fileOpenInbox.enqueue([]string{"first.png"}) // Same path, new intent.

	if legacy, err := app.GetStartupFile(); legacy != "" || err != nil {
		t.Fatalf("legacy endpoint = %q, %v", legacy, err)
	}
	first := app.PeekFileOpenRequest()
	if first == nil || first.Path != "first.png" || first.ID == "" {
		t.Fatalf("unexpected first request: %+v", first)
	}
	first.Path = "modified copy"
	if app.AckFileOpenRequest("wrong") || app.PeekFileOpenRequest().Path != "first.png" {
		t.Fatal("peek or an invalid ack changed pending data")
	}
	if !app.AckFileOpenRequest(first.ID) || app.AckFileOpenRequest(first.ID) {
		t.Fatal("ack should succeed exactly once for the head")
	}
	second := app.PeekFileOpenRequest()
	if second == nil || second.Path != "second.jpg" || !app.AckFileOpenRequest(second.ID) {
		t.Fatalf("second request lost: %+v", second)
	}
	third := app.PeekFileOpenRequest()
	if third == nil || third.Path != "first.png" || third.ID == first.ID || !app.AckFileOpenRequest(third.ID) || app.PeekFileOpenRequest() != nil {
		t.Fatalf("second deliberate open of the same path was not individually queued: %+v", third)
	}
}

func TestFileOpenInboxRetainsBursts(t *testing.T) {
	var inbox fileOpenInbox
	var producers sync.WaitGroup
	for range 20 {
		producers.Go(func() { inbox.enqueue([]string{"one.png", "two.png"}) })
	}
	producers.Wait()
	seen := make(map[string]bool)
	for range 20 {
		for _, path := range []string{"one.png", "two.png"} {
			item := inbox.peek()
			if item == nil || item.Path != path || seen[item.ID] || !inbox.ack(item.ID) {
				t.Fatalf("missing, duplicated, or reordered item: %+v", item)
			}
			seen[item.ID] = true
		}
	}
	if inbox.peek() != nil {
		t.Fatal("inbox should be empty")
	}
}
