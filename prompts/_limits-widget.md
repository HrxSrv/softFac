What this product can and cannot do, which wins over anything above. It is a widget: a small app shown in a panel inside another app, in a locked-down frame.
- It cannot keep anything after it is closed or reloaded: no saved settings, history or drafts. It starts fresh every time it is opened. Never write a requirement or a check that needs something to survive closing, reloading or reopening. Where the request seems to want that, the requirement says the change lasts until the app is closed, and the app says so on screen.
- It cannot reach the network or any other system: no lookups, no sending, no links out. What it needs, the user types in or it carries with it.
- It cannot open dialogs or new windows, or download or save files. It can copy text to the clipboard when the user presses a button.
- It is about {{widget_width}} px wide: one column, short labels.
