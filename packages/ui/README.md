# Shared UI

See [Components and style system](STYLE_SYSTEM.md) for Crease component adoption,
StyleX tokens, and theme guidance.

## Dialogs

Initialize a `Dialog.Model` with a stable, unique ID. Add `Dialog.Message` to
the parent message schema and route it through `Dialog.update`, retaining the
model and mapping its commands to the parent. Dispatch `RequestedOpen` from
the trigger. Foldkit manages the backdrop, Escape, focus, and scroll lock.

```ts
import { button, Dialog, field, input } from "@orumai/ui";

const editDialog = Dialog.init({ id: "edit-label" });
const toDialogMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotDialogMessage({ message });

Dialog.view(
  {
    model: model.editDialog,
    title: "Edit label",
    showCloseButton: false,
    toParentMessage: toDialogMessage,
    content: (initialFocus) =>
      h.form(
        [h.OnSubmit(Message.Saved())],
        [
          field("Label", input([...initialFocus], h), h),
          Dialog.footer(
            [
              button(
                {
                  onClick: toDialogMessage(Dialog.Message.RequestedClose()),
                  children: ["Cancel"],
                },
                h,
              ),
              button({ type: "submit", children: ["Save"] }, h),
            ],
            h,
          ),
        ],
      ),
  },
  h,
);
```

Send Cancel through the same `RequestedClose` path as Escape and backdrop
clicks. If a save blocks dismissal, guard that message in the parent and close
on success. Keep the same dialog model when replacing the contents of an open
dialog, and focus the next step's field after the update commits.

For a command palette, set `showHeader: false` and `padded: false` to let the
search row span the panel. The dialog keeps its accessible name from `title`,
with Escape and backdrop dismissal.

## Inline alerts

Use `alert` from `@orumai/ui` for persistent feedback in the affected workspace
or dialog. Pass the message, visual severity, and announcement mode separately.
Use `announcement: "status"` for routine recoverable failures and `"alert"`
when the user needs to hear the result immediately. Use `"static"` for a
message that only needs to remain visible, such as a background copy of an error
announced in the active dialog.

Render the alert with a `null` message before the request starts so its live
region is ready. Clear the message when recovery starts if the workflow already
does so. Pass an adjacent Retry control as `action`. Keep focus in the workflow
and associate field-specific validation with its control. Use the toast policy
below for outcomes that would otherwise go unnoticed.

## Toast notifications

`toastStack` from `@orumai/ui` uses Effect UI's ToastProvider with Orumai's
StyleX tokens and buttons.

Use toasts selectively for explicit user actions when they add useful information
or recovery. A visible change usually confirms success on its own, especially
when another readily available action can reverse it. Reversibility alone does
not require a notification.

- Show send confirmations, uncertain outcomes, partial success, and operational
  failures that would otherwise go unnoticed.
- Offer delete Undo when the item disappears and recovery requires finding Trash.
- Keep Links saves/deletes, archive moves, restores, read/unread changes, and
  sender preference changes quiet on success. Their visible state is sufficient.
- Successful retries silently dismiss the earlier failure. Restoring mail also
  dismisses its deletion Undo, including when restored through Trash.
- Keep validation, loading errors with Retry, and workflow instructions in context.
  Routine background work should not generate toasts.

Do not announce the same result both inline and in a toast. Never include
passwords, copied values, or decrypted vault content in notification state.

### Defaults

- Bottom-right, with at most three visible entries. The stack expands on hover
  or keyboard focus; older queued entries wait until space is available.
- Success, information, and neutral messages dismiss after four seconds.
- Errors, warnings, and any toast with an action stay until dismissed or acted on.
  Set `durationMs` on an entry to give it a custom lifetime.
- Hover and keyboard focus pause dismissal. Queued entries cannot expire unseen.
- F6 focuses the notification region. Tab reaches actions and dismiss buttons;
  Escape dismisses the focused toast. Notifications never take focus on arrival.
- Reduced-motion preferences disable transitions. Mobile placement includes the
  safe-area inset and the inherited `--bottom-nav-size`, if present.

### Integration

Mount `toastStack({ id, entries, onDismiss, onAction }, h)` near the
application root. Keep it mounted when the queue is empty so the live region
exists before notifications arrive. Entries go from oldest to newest. Give
each entry a stable ID and increment its revision to refresh its contents and
timer. The stack admits the newest three entries by default. The
`onDismiss` callback reports user dismissal or timer expiry, and `onAction`
reports activation of an entry's action. Both report the entry ID.

### Web application adoption

The web shell owns the queue in `apps/web/src/notifications.ts`. Features emit
typed outcomes with a stable key, variant, title, and optional description.
Repeating a key updates the existing toast. A `DismissNotification` outcome for
that key silently removes resolved failures or obsolete Undo actions.

Action payloads identify the original operation. Undo consumes the payload
once, and replacing or dismissing a toast removes the old action. Reload stays
available if the user cancels the reload confirmation.

Effect UI layers the viewport above dialogs. Escape inside a toast dismisses
it, and the mobile viewport sits above the bottom navigation. Notifications
survive ordinary navigation. Account resets clear the queue and advance its
generation, which remounts the stack and rejects events from the old account.

Links request IDs guard against stale responses and repeated completions.
Save/delete failures emit toasts; successful operations silently dismiss earlier
errors. Invalid URLs and loading failures stay beside the input or Retry control.

Mail send/reply results emit toasts, preserving drafts on failure. A sent email
with an unsaved copy or failed conversation completion produces a persistent
warning without a resend action. Compose validation stays inline. Archive moves
and restores complete quietly and clear earlier errors. Archive can be reversed
through the Inbox/Archive controls without a toast action.

Explicit read/unread, sender priority, and sender appearance changes report only
failures in toasts. Their menus close immediately, so an inline error could be
missed after navigation. Request state retains the original message subject or
sender address; successful retries quietly clear only that operation's error.
Automatic mark-as-read failures stay inline with the message. Loading, image,
and attachment recovery feedback also remains in context. A successful automatic
mark-as-read silently clears an earlier read-status error for that message.

Mail deletion retains Undo with a per-message key and the original subject. It
survives navigation and multiple operations, retains its target on failure, and
remains available if another restore is busy. Successful restoration removes the
Undo or restore error without adding a success toast.

Contacts/profile dialogs keep validation, load, and save failures inline beside
the form. Directory edits also keep errors inline while their editor is visible;
if the user leaves before a save fails, a toast identifies the original contact.
Successful saves stay quiet and clear any earlier toast for that contact.

Connected-client revocation failures stay inline on Settings, beside Revoke.
If the user navigates away while revocation is pending, a toast identifies the
client whose revocation failed. Success removes the row and silently clears an
earlier error. Client loading failures and Retry remain inline. Load/revoke
request IDs reject late completions after reset or a newer operation; client
identity includes both type and ID. Returning to inline feedback dismisses an
earlier toast to avoid duplicate announcements.

Account verification codes, credential-change instructions, validation, and
sign-in-again notices remain inline. A failed account action that completes away
from Settings emits only a generic toast; server messages, codes, passwords, and
entered values never enter notification state. Returning to Settings dismisses
that toast and restores the detailed inline context. Request IDs reject late
completions after account reset or a newer operation.

Vault clipboard feedback remains local to the field: a check icon and live
announcement confirm copying. Copy failures persist beside Copy until a retry
succeeds, with the message associated with the button for assistive technology.
Copying never emits a global notification or puts field labels, item metadata,
or decrypted values into application notification state. Responses from detached
fields or superseded copy attempts are ignored.

### Remaining feedback audit

The remaining surfaces intentionally retain local feedback:

| Surface                                                        | Feedback retained in context                                            | Reason                                                                                            |
| -------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Sign-in, password recovery, CLI and extension approval         | Validation, failures, verification and next-step instructions           | Users need the form or instruction to continue.                                                   |
| Mail, Links, Contacts and connected-client loading             | Loading, unavailable data, Retry, attachment and image errors           | The recovery control and affected content are visible together.                                   |
| Mail editor and compose attachments                            | Validation and file preparation errors                                  | Users must correct the draft or selected file.                                                    |
| Vault setup, unlock, editing, folders and lifecycle operations | Local errors and operation status                                       | Feedback belongs to the unlocked workspace; decrypted content stays out of the application queue. |
| Vault import and export                                        | Review, result counts, download confirmation and partial-export details | These are workflow results, including details needed to inspect incomplete exports.               |
| Extension popup                                                | Connection instructions, save confirmation and failures                 | The popup is a separate application; saving has no visible list update there.                     |

This completes the current toast migration audit. New feedback should follow the
selective policy above; an inline status or alert alone is not a reason to migrate.
