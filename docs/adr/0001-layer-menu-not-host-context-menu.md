# The layer menu is the plugin's own host-styled radio menu, not the host's native context menu

The host exposes a native context-menu system to every slot, and the polish icon
opens its layer menu on a right click — the gesture that system exists for — so
using it looked like the obvious choice. We decided against it: the native menu's
items carry action semantics only (label, shortcut, disabled, danger, icon,
submenu) and have no checked/radio state, so it cannot show which layer is
current, while the host's own UI spec requires `menu` + `menuitemradio` +
`aria-checked` for a value choice (`docs/dsh-ui-spec.md` 5.5). The layer is a
value, so the icon opens the plugin's own host-styled radio menu; the native
context-menu system stays available for future action-style menus.

## Considered Options

- **The host's native context menu** — the "right click" gesture already belongs
  to it, and it brings the host's own positioning and keyboard behaviour for
  free. Rejected: no item can be marked as the current value, so the menu could
  not answer "which layer am I on?" without a non-standard label hack.
- **The plugin's own host-styled radio menu** — chosen. Copying the host's menu
  surface, metrics and keyboard behaviour keeps the plugin looking like part of
  the host, and `menu`/`menuitemradio`/`aria-checked` is exactly the semantic
  the host's UI spec prescribes for value selection.

## Consequences

- The menu must reimplement the host's anchoring and keyboard behaviour itself
  (it cannot portal — no `react-dom`; see `docs/dsh-ui-spec.md` 0.4/5.5), so
  `position: fixed` plus the measured-delta correction is load-bearing and is
  kept under test.
- The plugin owns a duplicate of the host's menu styling and metrics; they are
  re-measured against the host like every other visible control (`AGENTS.md`).
- Action-style affordances (shortcuts, danger, submenus) are unavailable in this
  menu; if one is ever needed, the host's native system is the place for it.
