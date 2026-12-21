connect (first call)
  +   26 ms  Target.setDiscoverTargets          3.0 ms
  +   29 ms  Target.setAutoAttach               3.5 ms
  +   33 ms  Runtime.evaluate                   5.9 ms
  = 41 ms

open /article
  +    0 ms  Page.enable                        0.7 ms
  +    1 ms  Network.enable                     0.7 ms
  +    1 ms  Target.setAutoAttach               0.7 ms
  +    2 ms  Page.navigate                      84.9 ms
  +  150 ms  Page.getFrameTree                  0.8 ms
  +  150 ms  Runtime.evaluate                   1.1 ms
  +  151 ms  Accessibility.getFullAXTree        6.7 ms
  = 160 ms

open /form
  +    0 ms  Page.navigate                      3.1 ms
  +   65 ms  Page.getFrameTree                  0.7 ms
  +   66 ms  Runtime.evaluate                   0.8 ms
  +   66 ms  Accessibility.getFullAXTree        2.4 ms
  = 69 ms

type into "Full name"
  +    0 ms  DOM.focus                          0.6 ms
  +    1 ms  DOM.resolveNode                    0.4 ms
  +    1 ms  Runtime.callFunctionOn             0.3 ms
  +    2 ms  Runtime.releaseObject              0.4 ms
  +    2 ms  Input.dispatchKeyEvent             0.7 ms
  +    2 ms  Input.dispatchKeyEvent             0.7 ms
  +    2 ms  Input.insertText                   1.6 ms
  +  124 ms  Page.getFrameTree                  0.9 ms
  +  124 ms  Runtime.evaluate                   1.0 ms
  +  125 ms  Accessibility.getFullAXTree        2.8 ms
  = 128 ms

click "Create account" (fetches 40 ms)
  +    0 ms  DOM.scrollIntoViewIfNeeded         0.4 ms
  +    1 ms  DOM.getContentQuads                0.3 ms
  +    1 ms  DOM.resolveNode                    0.3 ms
  +    1 ms  Runtime.callFunctionOn             0.8 ms
  +    2 ms  Input.dispatchMouseEvent           1.0 ms
  +    2 ms  Runtime.releaseObject              1.1 ms
  +    2 ms  Input.dispatchMouseEvent           1.2 ms
  +    2 ms  Input.dispatchMouseEvent           7.8 ms
  +  157 ms  Page.getFrameTree                  0.8 ms
  +  157 ms  Runtime.evaluate                   0.9 ms
  +  158 ms  Accessibility.getFullAXTree        1.9 ms
  = 160 ms

open /real/hn
  +    0 ms  Page.navigate                      10.2 ms
  +  159 ms  Page.getFrameTree                  1.9 ms
  +  159 ms  Runtime.evaluate                   2.1 ms
  +  161 ms  Accessibility.getFullAXTree        598.6 ms
  = 820 ms

snapshot /real/hn
  +    0 ms  Page.getFrameTree                  1.1 ms
  +    0 ms  Runtime.evaluate                   1.3 ms
  +    1 ms  Accessibility.getFullAXTree        486.4 ms
  = 538 ms

type on /real/hn
  +    0 ms  DOM.focus                          1.3 ms
  +    1 ms  DOM.resolveNode                    4.8 ms
  +    6 ms  Runtime.callFunctionOn             0.4 ms
  +    7 ms  Runtime.releaseObject              0.3 ms
  +    7 ms  Input.dispatchKeyEvent             1.0 ms
  +    7 ms  Input.dispatchKeyEvent             1.1 ms
  +    7 ms  Input.insertText                   1.1 ms
  +  128 ms  Page.getFrameTree                  0.6 ms
  +  128 ms  Runtime.evaluate                   0.7 ms
  +  129 ms  Accessibility.getFullAXTree        462.2 ms
  = 643 ms

