Chrome http://127.0.0.1:38647, 7 runs, medians, ms

| Page | DOM elements | AX nodes | AX answer | getFullAXTree round trip | JSON.parse | Kothar render+format | Kothar browser_snapshot (whole) | Kothar text chars (all parts) | In-page prototype | In-page answer | In-page text chars |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| /article | 48 | 159 | 0.07 MB | 3 | 0.3 | 0.4 | 4 | 6,296 | 1 | 6 KB | 6,426 |
| /docs | 1,752 | 4,391 | 1.65 MB | 55 | 5.4 | 4.7 | 65 | 62,607 | 9 | 69 KB | 66,630 |
| /spa | 3,022 | 7,836 | 2.92 MB | 85 | 9.9 | 6.4 | 100 | 81,778 | 12 | 73 KB | 65,534 |
| /real/hn | 18,256 | 31,594 | 12.24 MB | 442 | 41.6 | 47.4 | 581 | 409,191 | 107 | 456 KB | 445,492 |
| /real/github-pr | 5,600 | 6,928 | 2.34 MB | 93 | 9.4 | 4.6 | 109 | 59,464 | 6 | 6 KB | 5,713 |
| /real/python-docs | 20,368 | 44,544 | 14.38 MB | 537 | 51.3 | 44.3 | 577 | 350,165 | 80 | 423 KB | 409,192 |
| /real/ikea-grid | 1,976 | 2,331 | 0.90 MB | 26 | 4.8 | 2.5 | 33 | 28,022 | 8 | 18 KB | 17,795 |
