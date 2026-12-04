---
type: Requirements
title: "Patreon VOD on the TV — Jellyfin as the frontend over a Referer-proxying Patreon bridge — requirements"
description: "Acceptance criteria for the .strm generator's pass shape: a quiet half-hourly pass costs one small listing per campaign instead of a full walk, a new video post still generates on the next pass, only a completely listed campaign is pruned from (the nightly --full walk is the prune point), a refused egress fails fast instead of spending the deadline, and the CronJobs run where Patreon accepts the egress. Every entry is @draft: an agent drafted it against the 2026-11-19/20 outage evidence, and a human has not accepted it."
status: in_progress
parent_plan: /patreon-watch-tracking.md
timestamp: 2026-11-20
related:
  - /patreon-watch-tracking.md
---

# Patreon VOD on the TV — requirements

These entries describe the generator's pass shape after the 2026-11-19/20
outage: 24 consecutive `*/30` Jobs failed on one node at `posts for campaign
4820774: upstream 403` while the three pods that ran elsewhere paged all 15
campaigns with the same session, so the refusal tracked the caller's egress IP
and the volume it sent — not the session and not the campaign (evidence in
`open-questions.md` Q7's amendment and in `k8s/apps/patreon-media/patreon-generator.ncl`
§ NODE PIN).

Every entry is `@draft`: an agent drafted the statement against that evidence
and the code in `containers/patreon-media/src/generator.ts`; a human has not
accepted it. The machinery exists, so no entry is `@unimplemented`. Drafted
outside a grill session, so there is no branch log and no `## Provenance`
block: each entry's check is the test, manifest or command named under it.

Format and binding: [`.agents/plans/REQUIREMENTS-FORMAT.md`](../REQUIREMENTS-FORMAT.md).

## `PWT3` — the generator's pass

```gherkin
@technical @draft
Scenario: 01-a-quiet-pass-probes-instead-of-walking — a pass with nothing new costs one small listing per campaign
  Given a campaign whose newest video posts are already items in the library
  When the half-hourly generator pass runs
  Then that campaign is answered with a single probe request and is not paged to the end of its cursor
  And the report counts it as probed and skipped, never as deep-walked
```

Check: `containers/patreon-media/tests/generator_test.ts` — "given every
newest video post is already in the library, … then it probes once per
campaign and walks nothing" (asserts one `page[count]=probeSize` request, zero
`page[count]=pageSize` requests, `campaignsSkipped = 1`, and
`apiRequests = 2` for one campaign). A campaign whose newest post is audio
(the Escape Artists shape) is covered by the next test: a non-video post is
never an item, so it never forces a walk.

```gherkin
@technical @draft
Scenario: 02-a-new-video-post-still-lands-on-the-next-pass — probing delays nothing that is new
  Given a campaign with a video post that has no item in the library
  When the half-hourly generator pass runs
  Then that campaign is paged to the end of its cursor
  And the new post's item is written
```

Check: the same suite — "given a video post newer than anything in the
library, … then that campaign is walked to the end of its cursor and the item
lands".

```gherkin
@technical @draft
Scenario: 03-only-a-completely-listed-campaign-is-pruned-from — a removal waits for the walk that lists the whole campaign
  Given an item whose post is no longer on Patreon
  When a pass probes that campaign and finds nothing new
  Then the item is deferred rather than pruned
  And the nightly full pass, which lists every campaign, prunes it
```

Check: the same suite — "given a post removed from Patreon and nothing new, …
then the item is deferred and the nightly --full walk prunes it" (plus the two
`--full` removal tests and the held-vs-pruned campaign-isolation test). A
campaign whose listing is *refused* keeps the stricter rule it already had: its
items are held, because a refusal is not a removal.

```gherkin
@technical @draft
Scenario: 04-a-refused-egress-fails-fast — two refusals in a row end the run instead of the deadline
  Given consecutive campaigns whose listing requests are refused
  When the second refusal arrives
  Then the run fails without requesting the remaining campaigns
  And a single refusal among successful campaigns still leaves the run successful and that campaign reported
```

Check: the same suite — "given two campaigns refused in a row, … then it
aborts instead of spending the deadline on the rest" (asserts only two
`campaign_failed` lines and that the third campaign is never asked), alongside
the unchanged campaign-isolation tests for the one-refusal and
every-campaign-refused cases.

```gherkin
@technical @draft
Scenario: 05-the-generator-runs-where-its-egress-is-accepted — placement follows the egress property, not capacity
  Given one node whose public egress IP Patreon accepts and one whose it refuses
  When a generator CronJob schedules a pod
  Then the pod runs on a node whose egress Patreon accepts
  And no generator pod is scheduled on the refused-egress node
```

Check: `k8s/apps/patreon-media/patreon-generator.ncl` sets
`nodeSelector."kubernetes.io/hostname" = "jubilee"` on both CronJobs (rendered
into `jobTemplate.spec.template.spec` in
`resources/patreon-generator.yaml`); the observed check is
`kubectl -n patreon-media get pods -o wide` naming jubilee for every generator
pod. The pin's reason — and why `kiva.io/ingress-lan` was not the label — is
recorded in that file's § NODE PIN, not in the manifest alone.

## Requirement → phase

| Phase | Scenarios |
|-------|-----------|
| PWT3 | 01-a-quiet-pass-probes-instead-of-walking, 02-a-new-video-post-still-lands-on-the-next-pass, 03-only-a-completely-listed-campaign-is-pruned-from, 04-a-refused-egress-fails-fast, 05-the-generator-runs-where-its-egress-is-accepted |
