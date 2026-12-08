| Run | Event | Tests | Failed | Flaky | Groups before | of which "Test timeout" | Failure groups after | Flaky groups after | AI calls (no cache) | branch cache | shared cache | Est. input tokens | Est. cost Haiku 5.5 | Est. cost, branch cache |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 47760495553 | schedule | 4363 | 533 | 17 | 60 | 2 | 73 | 10 | 10 | 10 | 10 | 16011 | $0.00285 | $0.00285 |
| 47792097412 | merge_group | 899 | 1 | 0 | 1 | 1 | 1 | 0 | 1 | 1 | 1 | 515 | $0.00018 | $0.00018 |
| 47795390913 | merge_group | 899 | 1 | 4 | 1 | 0 | 1 | 4 | 5 | 5 | 5 | 3731 | $0.00100 | $0.00100 |
| 47802693612 | merge_group | 899 | 0 | 6 | 0 | 0 | 0 | 6 | 6 | 6 | 4 | 4389 | $0.00119 | $0.00119 |
| 47806761100 | pull_request | 708 | 1 | 2 | 1 | 0 | 1 | 2 | 3 | 3 | 1 | 2203 | $0.00060 | $0.00060 |
| 47807781141 | pull_request | 708 | 3 | 2 | 3 | 0 | 3 | 2 | 5 | 5 | 4 | 3582 | $0.00098 | $0.00098 |
| 47808171064 | pull_request | 708 | 1 | 1 | 1 | 0 | 1 | 1 | 2 | 2 | 2 | 1106 | $0.00036 | $0.00036 |
| 47810870910 | merge_group | 899 | 0 | 1 | 0 | 0 | 0 | 1 | 1 | 1 | 0 | 539 | $0.00018 | $0.00018 |
| 47811927082 | merge_group | 924 | 0 | 2 | 0 | 0 | 0 | 2 | 2 | 2 | 1 | 1607 | $0.00041 | $0.00041 |
| 47816251096 | merge_group | 924 | 0 | 2 | 0 | 0 | 0 | 2 | 2 | 2 | 0 | 1665 | $0.00042 | $0.00042 |
| 47817113683 | pull_request | 709 | 1 | 1 | 1 | 0 | 1 | 1 | 2 | 2 | 1 | 1445 | $0.00039 | $0.00039 |
| 47819428091 | pull_request | 709 | 313 | 1 | 10 | 1 | 12 | 1 | 10 | 10 | 10 | 6907 | $0.00194 | $0.00194 |
| 47821082864 | pull_request | 709 | 1 | 4 | 1 | 0 | 1 | 3 | 4 | 2 | 0 | 3957 | $0.00090 | $0.00045 |
| 47829307949 | pull_request | 709 | 313 | 1 | 10 | 1 | 12 | 1 | 10 | 10 | 1 | 7007 | $0.00195 | $0.00195 |
| 47834494807 | merge_group | 902 | 1 | 1 | 1 | 1 | 1 | 1 | 2 | 2 | 0 | 1303 | $0.00038 | $0.00038 |
| 47838759391 | merge_group | 926 | 0 | 2 | 0 | 0 | 0 | 2 | 2 | 2 | 1 | 1343 | $0.00038 | $0.00038 |
| 47842364042 | merge_group | 903 | 5 | 2 | 3 | 0 | 3 | 2 | 5 | 5 | 3 | 3884 | $0.00101 | $0.00101 |
| 47843992067 | merge_group | 904 | 5 | 2 | 3 | 0 | 3 | 2 | 5 | 5 | 0 | 3484 | $0.00097 | $0.00097 |
| 47846152637 | merge_group | 904 | 5 | 2 | 3 | 0 | 3 | 1 | 4 | 4 | 0 | 3693 | $0.00087 | $0.00087 |
| 47850121761 | merge_group | 904 | 5 | 1 | 3 | 0 | 3 | 1 | 4 | 4 | 0 | 2789 | $0.00078 | $0.00078 |
| 47851867481 | merge_group | 904 | 5 | 1 | 3 | 0 | 3 | 1 | 4 | 4 | 0 | 3039 | $0.00080 | $0.00080 |
| 47868093197 | pull_request | 713 | 8 | 1 | 5 | 0 | 5 | 1 | 6 | 6 | 4 | 6206 | $0.00137 | $0.00137 |
| 47869729693 | pull_request | 713 | 1 | 0 | 1 | 0 | 1 | 0 | 1 | 1 | 1 | 829 | $0.00021 | $0.00021 |
| 47873741609 | pull_request | 713 | 8 | 0 | 5 | 0 | 5 | 0 | 5 | 0 | 0 | 5360 | $0.00116 | $0.00000 |
| **Total (24 runs)** | | 23253 | 1211 | 56 | 116 | 6 | 133 | 47 | 101 | 94 | 49 | 86594 | $0.02128 | $0.01968 |

Median per run: AI calls 4, est input tokens 3262, est cost Haiku $0.00084, Sonnet $0.01673
Runs with at least one flaky test: 21/24; flaky tests with a group before: 0, after: 56 (in 47 flaky-only groups or joined to failure groups)

## Measured with the API (101 calls, 24 runs: 47760495553, 47792097412, 47795390913, 47802693612, 47806761100, 47807781141, 47808171064, 47810870910, 47811927082, 47816251096, 47817113683, 47819428091, 47821082864, 47829307949, 47834494807, 47838759391, 47842364042, 47843992067, 47846152637, 47850121761, 47851867481, 47868093197, 47869729693, 47873741609; model claude-haiku-5-5)

| | Estimate (same groups) | Measured | Measured ÷ estimate |
|---|---|---|---|
| Input tokens per call | 857 | 1378 | 1.61× |
| Output tokens per call | 250 (assumed) | 500 (of which thinking 250) | 2.00× |
| Cost per call, Haiku 5.5 | $0.00021 | $0.00039 | 1.84× |
| Cost of these 101 calls | $0.02129 | $0.03915 | |

Replies that hit max_tokens: 1 of 101. Replies sent with a higher limit that used 700 or more tokens (would have been cut at Spectra's old 700): 5.
Every run measured (24 runs, no cache): median $0.00150 per run, max $0.00545, total $0.03915 (estimate: median $0.00084, total $0.02128).

## Measured cost by prompt version

Calls are repeated samples of the same groups. "vs no context" divides each version's cost by the no-context cost of the same groups (from the table above).

| Prompt | Calls | Runs | Input tokens per call | Output tokens per call | Cost per call | vs no context, same groups | Hit max_tokens |
|---|---|---|---|---|---|---|---|
| No context (original prompt) | 101 | 24 | 1378 | 500 | $0.00039 | 1.00× | 1 |
| Run context, prototype (finding 8) | 35 | 4 | 1855 | 605 | $0.00049 | 1.13× | 0 |
| Run context as shipped (PR #37) | 234 | 12 | 1660 | 585 | $0.00046 | 1.14× | 0 |
| Run + change context, wording 1 (finding 9) | 129 | 10 | 1965 | 675 | $0.00053 | 1.40× | 0 |
| Run + change context, wording 2 (rejected) | 78 | 4 | 2113 | 782 | $0.00060 | 1.60× | 0 |
| Run + change context, wording 3 (final) | 129 | 10 | 2027 | 701 | $0.00055 | 1.45× | 0 |
