`pw` drives a real browser from the shell. Each call is one command, and the browser stays open between calls.
- `pw open "<url>"` opens the browser at an address. Do this first.
- `pw snapshot` prints the page as a tree of elements. Each element has a ref such as `e12`. Refs change after every action, so take a new snapshot before you act again.
- `pw click e12`, `pw fill e12 "text"`, `pw select e12 "option"`, `pw check e12`, `pw uncheck e12`, `pw press Enter`
- `pw goto "<url>"` goes to another address. `pw reload` reloads the page.
- `pw find "text"` searches the page for text.
- `pw eval "() => document.body.innerText"` prints the visible text of the page.
- `pw console` prints browser console messages.
Run one `pw` command per shell call. Do not chain commands.
