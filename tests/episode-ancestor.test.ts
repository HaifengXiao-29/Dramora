import { describe, expect, it } from "vitest";

import { EPISODE_LIMITS, EPISODE_VERSION_HISTORY_LIMIT, type EpisodeVersionKind } from "@/lib/config/episodes";
import {
  EPISODE_VERSION_CHAIN_MAX,
  generatedAncestor,
  pinnedGeneratedVersion,
  type EpisodeVersionLink,
} from "@/lib/episodes/ancestor";

/**
 * The generated-ancestor rule (lib/episodes/ancestor.ts, decision record
 * D-9): an edit's scenes are its generated ancestor's, found by walking
 * base_version_id while the kind is 'edit' — over the whole chain, not the
 * episode page's 30 loaded versions.
 */

const version = (
  id: string,
  kind: EpisodeVersionKind,
  baseVersionId: string | null,
  status: EpisodeVersionLink["status"] = "completed",
): EpisodeVersionLink => ({ id, kind, baseVersionId, status });

/** A generated version "g" and `depth` edits on top of each other: e1 → g, e2 → e1, … (newest first, like a history). */
function editChain(depth: number): EpisodeVersionLink[] {
  const edits = Array.from({ length: depth }, (_, index) => version(`e${index + 1}`, "edit", index === 0 ? "g" : `e${index}`));
  return [...edits.reverse(), version("g", "episode", null)];
}

describe("generatedAncestor", () => {
  it("is the version itself when it isn't an edit (episode, scene and dialogue versions are generated)", () => {
    const versions = [version("d", "dialogue", "s"), version("s", "scene", "g"), version("g", "episode", null)];
    for (const entry of versions) expect(generatedAncestor(entry, versions)).toBe(entry);
  });

  it("walks an edit to the generated version it was made from, through edits of edits", () => {
    const versions = editChain(3);
    const newest = versions[0];
    expect(newest.id).toBe("e3");
    expect(generatedAncestor(newest, versions)?.id).toBe("g");
  });

  it("stops at the nearest generated version: a scene rewrite made on an edit starts a new breakdown", () => {
    // g ← e1 ← s (a scene regeneration of the edit) ← e2
    const versions = [
      version("e2", "edit", "s"),
      version("s", "scene", "e1"),
      version("e1", "edit", "g"),
      version("g", "episode", null),
    ];
    expect(generatedAncestor(versions[0], versions)?.id).toBe("s");
    expect(generatedAncestor(versions[2], versions)?.id).toBe("g");
  });

  it(`resolves chains deeper than the ${EPISODE_VERSION_HISTORY_LIMIT} versions the episode page loads`, () => {
    const versions = editChain(EPISODE_VERSION_CHAIN_MAX - 1);
    expect(versions).toHaveLength(EPISODE_VERSION_CHAIN_MAX);
    expect(generatedAncestor(versions[0], versions)?.id).toBe("g");
    // The page's window (its 30 newest versions) can't see that far back: the reason for the whole chain.
    const pageWindow = versions.slice(0, EPISODE_VERSION_HISTORY_LIMIT);
    expect(generatedAncestor(pageWindow[0], pageWindow)).toBeNull();
  });

  it("finds a restored version's own ancestor, not the newest generated version", () => {
    // v1 generated, e1 its edit, v2 a newer generation; the user restored e1.
    const versions = [version("v2", "episode", "e1"), version("e1", "edit", "v1"), version("v1", "episode", null)];
    const restored = versions[1];
    expect(generatedAncestor(restored, versions)?.id).toBe("v1");
  });

  it("is null when a base is missing: not in the chain given, or deleted (base_version_id null)", () => {
    expect(generatedAncestor(version("e1", "edit", "gone"), [version("e1", "edit", "gone")])).toBeNull();
    const orphan = version("e1", "edit", null);
    expect(generatedAncestor(orphan, [orphan, version("g", "episode", null)])).toBeNull();
  });

  it("never loops on a cycle of edits (corrupt data)", () => {
    const versions = [version("a", "edit", "b"), version("b", "edit", "c"), version("c", "edit", "a")];
    expect(generatedAncestor(versions[0], versions)).toBeNull();
    const self = version("s", "edit", "s");
    expect(generatedAncestor(self, [self])).toBeNull();
  });

  it("keeps the caller's own row type", () => {
    type Row = EpisodeVersionLink & { versionNumber: number };
    const rows: Row[] = [
      { ...version("e1", "edit", "g"), versionNumber: 2 },
      { ...version("g", "episode", null), versionNumber: 1 },
    ];
    expect(generatedAncestor(rows[0], rows)?.versionNumber).toBe(1);
  });
});

describe("pinnedGeneratedVersion", () => {
  it("is the completed generated version a version id reads its scenes from", () => {
    const versions = editChain(2);
    expect(pinnedGeneratedVersion("e2", versions)?.id).toBe("g");
    expect(pinnedGeneratedVersion("g", versions)?.id).toBe("g");
  });

  it("is null for an unknown id, a broken chain or a generated version that isn't completed", () => {
    expect(pinnedGeneratedVersion("nope", editChain(2))).toBeNull();
    expect(pinnedGeneratedVersion("e1", [version("e1", "edit", "missing")])).toBeNull();
    expect(pinnedGeneratedVersion("p", [version("p", "episode", null, "processing")])).toBeNull();
    expect(pinnedGeneratedVersion("f", [version("f", "scene", "g", "failed"), version("g", "episode", null)])).toBeNull();
  });

  it("the chain bound is the database's bound on an episode's versions", () => {
    expect(EPISODE_VERSION_CHAIN_MAX).toBe(EPISODE_LIMITS.versionsMax);
    expect(EPISODE_VERSION_CHAIN_MAX).toBeGreaterThan(EPISODE_VERSION_HISTORY_LIMIT);
  });
});
