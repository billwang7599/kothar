Host: kothar-ci, 13th Gen Intel(R) Core(TM) i5-13500 × 8, 8 GB, linux; Google Chrome for Testing 159.0.8154.6, headless; Node v26.14.0; 7 rounds; 2026-12-21T19:37:29.045Z

## Local test pages

### Per action (ms, median / p95)

| Action | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| connect | 70 / 222 | 77 / 82 | 264 / 288 | 363 / 432 | 115 / 212 |
| server start (spawn + handshake) | n/a | n/a | 228 / 249 | 174 / 228 | n/a |
| navigate | 113 / 324 | 127 / 339 | 42 / 94 | 118 / 126 | 22 / 50 |
| snapshot | 3.9 / 114 | 5.1 / 129 | 3.8 / 45 | 4.3 / 87 | 12 / 81 |
| open → loaded page text in hand | 113 / 324 | 127 / 339 | 53 / 242 | 130 / 303 | 40 / 314 |
| find text | 3.6 / 112 | 4.4 / 128 | 5.1 / 62 | n/a | n/a |
| click | 158 / 165 | 160 / 173 | 583 / 1056 | 240 / 243 | 62 / 85 |
| type | 129 / 144 | 129 / 149 | 15 / 33 | 244 / 262 | 57 / 65 |
| screenshot | 40 / 64 | 42 / 72 | 46 / 77 | 27 / 41 | 52 / 66 |
| new tab | 83 / 89 | 88 / 96 | 57 / 66 | 136 / 138 | 30 / 35 |

### open → loaded page text in hand, per page (ms, median / p95)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /article | 113 / 126 | 127 / 139 | 53 / 58 | 130 / 133 | 40 / 177 |
| /docs | 136 / 155 | 149 / 159 | 128 / 155 | 207 / 219 | 115 / 135 |
| /form | 70 / 71 | 70 / 72 | 45 / 46 | 123 / 126 | 33 / 36 |
| /spa | 312 / 329 | 329 / 600 | 241 / 248 | 297 / 307 | 310 / 334 |
| /cookie | 68 / 69 | 69 / 74 | 40 / 45 | 116 / 121 | 30 / 34 |

### navigate, per page (ms, median / p95)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /article | 113 / 126 | 127 / 139 | 47 / 52 | 120 / 121 | 24 / 162 |
| /docs | 136 / 155 | 149 / 159 | 89 / 110 | 125 / 132 | 36 / 50 |
| /form | 70 / 71 | 70 / 72 | 42 / 42 | 118 / 121 | 21 / 22 |
| /spa | 312 / 329 | 329 / 600 | 30 / 35 | 113 / 115 | 15 / 19 |
| /cookie | 68 / 69 | 69 / 74 | 38 / 42 | 113 / 118 | 19 / 22 |

### snapshot, per page (ms, median / p95)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /article | 3.9 / 4.9 | 5.1 / 8.0 | 6.1 / 6.9 | 9.8 / 11 | 15 / 16 |
| /docs | 68 / 72 | 77 / 83 | 41 / 45 | 83 / 91 | 80 / 85 |
| /form | 2.4 / 2.5 | 2.3 / 3.4 | 3.8 / 4.5 | 4.3 / 5.5 | 12 / 13 |
| /spa | 106 / 115 | 125 / 168 | 2.1 / 2.4 | 1.9 / 2.4 | 9.8 / 12 |
| /cookie | 1.7 / 1.8 | 2.0 / 2.6 | 2.6 / 3.1 | 2.6 / 3.2 | 11 / 12 |

### find text, per page (ms, median / p95)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /article | 3.6 / 4.4 | 4.4 / 4.9 | 5.1 / 6.2 | – | – |
| /docs | 61 / 67 | 74 / 80 | 36 / 62 | – | – |
| /form | 2.0 / 2.8 | 2.2 / 3.0 | 2.9 / 4.3 | – | – |
| /spa | 109 / 117 | 123 / 155 | 59 / 68 | – | – |
| /cookie | 1.6 / 1.9 | 2.0 / 2.7 | 2.0 / 2.8 | – | – |

### click, per page (ms, median / p95)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /form | 159 / 162 | 161 / 162 | 1054 / 1056 | 240 / 243 | 57 / 64 |
| /spa | 160 / 170 | 167 / 176 | 583 / 594 | 240 / 241 | 71 / 88 |
| /cookie | 125 / 126 | 127 / 127 | 531 / 548 | 229 / 242 | 61 / 62 |

### type, per page (ms, median / p95)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /form | 127 / 129 | 128 / 129 | 29 / 33 | 259 / 262 | 56 / 57 |
| /spa | 141 / 144 | 147 / 149 | 12 / 15 | 237 / 248 | 63 / 65 |

### Extra reads before the loaded content showed (median)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /article | 0 | 0 | 1 | 1 | 1 |
| /docs | 0 | 0 | 1 | 1 | 1 |
| /form | 0 | 0 | 1 | 1 | 1 |
| /spa | 0 | 0 | 55 | 17 | 17 |
| /cookie | 0 | 0 | 1 | 1 | 1 |

### What the agent reads: characters, ≈ tokens at chars/4 (navigate answer / snapshot answer)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /article | 6,367 (1,592) / 6,367 (1,592) | 6,367 (1,592) / 6,367 (1,592) | 280 (70) / 7,674 (1,919) | 146 (37) / 6,980 (1,745) | 68 (17) / 7,304 (1,826) |
| /docs | 12,100 (3,025) / 12,100 (3,025) | 12,100 (3,025) / 12,100 (3,025) | 257 (64) / 106,340 (26,585) | 123 (31) / 70,823 (17,706) | 48 (12) / 85,645 (21,411) |
| /form | 408 (102) / 408 (102) | 408 (102) / 408 (102) | 356 (89) / 1,132 (283) | 115 (29) / 1,079 (270) | 40 (10) / 1,122 (281) |
| /spa | 12,077 (3,019) / 12,077 (3,019) | 12,077 (3,019) / 12,077 (3,019) | 248 (62) / 131 (33) | 114 (29) / 109 (27) | 40 (10) / 38 (10) |
| /cookie | 3,148 (787) / 3,148 (787) | 3,148 (787) / 3,148 (787) | 264 (66) / 3,454 (864) | 129 (32) / 3,238 (810) | 52 (13) / 3,319 (830) |

### Bytes over the DevTools connection, both ways (median): navigate / snapshot / find

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /article | 8.7 KB / 5.4 KB / 5.4 KB | 8.6 KB / 5.0 KB / 5.1 KB | 93 KB / 7.1 KB / 3.2 KB | 22 KB / 68 KB / – | 12 KB / 77 KB / – |
| /docs | 96 KB / 94 KB / 94 KB | 95 KB / 93 KB / 93 KB | 110 KB / 25 KB / 21 KB | 22 KB / 1,687 KB / – | 13 KB / 1,697 KB / – |
| /form | 5.3 KB / 2.3 KB / 2.3 KB | 4.8 KB / 1.9 KB / 1.9 KB | 92 KB / 7.1 KB / 3.1 KB | 25 KB / 32 KB / – | 13 KB / 41 KB / – |
| /spa | 131 KB / 128 KB / 128 KB | 130 KB / 128 KB / 128 KB | 90 KB / 7.1 KB / 19 KB | 24 KB / 3.1 KB / – | 15 KB / 13 KB / – |
| /cookie | 5.3 KB / 0.7 KB / 0.7 KB | 4.8 KB / 0.4 KB / 0.4 KB | 92 KB / 7.1 KB / 3.1 KB | 23 KB / 28 KB / – | 13 KB / 38 KB / – |

## Saved real pages

### Per action (ms, median / p95)

| Action | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| navigate | 350 / 853 | 371 / 988 | 560 / 851 | 283 / 360 | 240 / 314 |
| snapshot | 101 / 604 | 138 / 707 | 126 / 621 | 159 / 765 | 165 / 678 |
| open → loaded page text in hand | 350 / 853 | 371 / 988 | 685 / 1463 | 511 / 1065 | 398 / 965 |
| find text | 104 / 613 | 125 / 741 | 113 / 564 | n/a | n/a |
| screenshot | 30 / 93 | 29 / 99 | 60 / 106 | 26 / 93 | 46 / 109 |

### open → loaded page text in hand, per page (ms, median / p95)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /real/hn | 785 / 815 | 886 / 988 | 1446 / 1513 | 896 / 932 | 905 / 967 |
| /real/github-pr | 320 / 350 | 350 / 371 | 654 / 685 | 501 / 511 | 370 / 398 |
| /real/python-docs | 839 / 926 | 941 / 1545 | 912 / 944 | 1031 / 1083 | 927 / 965 |
| /real/ikea-grid | 155 / 174 | 163 / 187 | 232 / 239 | 282 / 293 | 165 / 215 |

### navigate, per page (ms, median / p95)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /real/hn | 785 / 815 | 886 / 988 | 841 / 868 | 278 / 286 | 261 / 289 |
| /real/github-pr | 320 / 350 | 350 / 371 | 531 / 560 | 346 / 362 | 217 / 240 |
| /real/python-docs | 839 / 926 | 941 / 1545 | 574 / 598 | 295 / 318 | 313 / 320 |
| /real/ikea-grid | 155 / 174 | 163 / 187 | 195 / 203 | 232 / 240 | 117 / 151 |

### snapshot, per page (ms, median / p95)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /real/hn | 532 / 543 | 617 / 664 | 607 / 645 | 619 / 659 | 656 / 678 |
| /real/github-pr | 99 / 101 | 119 / 138 | 124 / 126 | 148 / 159 | 144 / 165 |
| /real/python-docs | 594 / 615 | 696 / 753 | 336 / 355 | 739 / 770 | 616 / 697 |
| /real/ikea-grid | 34 / 42 | 40 / 44 | 36 / 39 | 50 / 53 | 51 / 64 |

### find text, per page (ms, median / p95)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /real/hn | 525 / 533 | 619 / 653 | 548 / 573 | – | – |
| /real/github-pr | 98 / 104 | 114 / 125 | 110 / 113 | – | – |
| /real/python-docs | 604 / 636 | 704 / 757 | 368 / 386 | – | – |
| /real/ikea-grid | 31 / 38 | 40 / 43 | 33 / 37 | – | – |

### type, per page (ms, median / p95)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /real/hn | 645 / 657 | 750 / 797 | 556 / 581 | 245 / 296 | 50 / 63 |
| /real/python-docs | 717 / 764 | 827 / 878 | 259 / 350 | 227 / 258 | 54 / 55 |
| /real/ikea-grid | 160 / 170 | 164 / 174 | 32 / 35 | 245 / 249 | – |

### Extra reads before the loaded content showed (median)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /real/hn | 0 | 0 | 1 | 1 | 1 |
| /real/github-pr | 0 | 0 | 1 | 1 | 1 |
| /real/python-docs | 0 | 0 | 1 | 1 | 1 |
| /real/ikea-grid | 0 | 0 | 1 | 1 | 1 |

### What the agent reads: characters, ≈ tokens at chars/4 (navigate answer / snapshot answer)

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /real/hn | 12,153 (3,038) / 12,153 (3,038) | 12,153 (3,038) / 12,153 (3,038) | 458 (115) / 1,409,250 (352,313) | 313 (78) / 552,508 (138,127) | 103 (26) / 1,159,833 (289,958) |
| /real/github-pr | 12,204 (3,051) / 12,204 (3,051) | 12,204 (3,051) / 12,204 (3,051) | 517 (129) / 126,926 (31,732) | 495 (124) / 108,178 (27,045) | 153 (38) / 83,662 (20,916) |
| /real/python-docs | 12,086 (3,022) / 12,086 (3,022) | 12,086 (3,022) / 12,086 (3,022) | 453 (113) / 767,845 (191,961) | 326 (82) / 645,321 (161,330) | 89 (22) / 667,684 (166,921) |
| /real/ikea-grid | 12,017 (3,004) / 11,901 (2,975) | 12,017 (3,004) / 11,901 (2,975) | 429 (107) / 51,827 (12,957) | 274 (69) / 34,732 (8,683) | 65 (16) / 28,230 (7,058) |

### Bytes over the DevTools connection, both ways (median): navigate / snapshot / find

| Page | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /real/hn | 937 KB / 933 KB / 934 KB | 937 KB / 933 KB / 933 KB | 273 KB / 187 KB / 183 KB | 48 KB / 12,538 KB / – | 34 KB / 18,302 KB / – |
| /real/github-pr | 160 KB / 152 KB / 152 KB | 159 KB / 151 KB / 151 KB | 121 KB / 28 KB / 24 KB | 200 KB / 2,398 KB / – | 96 KB / 2,897 KB / – |
| /real/python-docs | 900 KB / 897 KB / 897 KB | 900 KB / 896 KB / 896 KB | 210 KB / 124 KB / 120 KB | 48 KB / 14,728 KB / – | 26 KB / 16,977 KB / – |
| /real/ikea-grid | 66 KB / 59 KB / 59 KB | 65 KB / 59 KB / 59 KB | 109 KB / 16 KB / 12 KB | 158 KB / 921 KB / – | 88 KB / 1,017 KB / – |

## Other

### Screenshot size (bytes, median over all pages)

| Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---:|---:|---:|---:|---:|
| 85,869 | 95,880 | 100,674 | 133,953 | 100,673 |

### Was the action done when the tool answered? (untimed snapshot right after; passes / runs)

| Check | Kothar | Kothar (direct route) | Playwright MCP | Chrome DevTools MCP | agent-browser |
|---|---:|---:|---:|---:|---:|
| /form click button "Create account" | 7/7 | 7/7 | 7/7 | 7/7 | 7/7 |
| /spa click button "Hats" | 7/7 | 7/7 | 7/7 | 7/7 | 7/7 |
| /spa type textbox "Filter" | 7/7 | 7/7 | 7/7 | 7/7 | 7/7 |
| /cookie click button "Accept all" | 7/7 | 7/7 | 7/7 | 7/7 | 7/7 |

### Failures

- 7× agent-browser · type /real/ikea-grid · No ref on combobox "Search by product"

