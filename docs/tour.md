# The opening tour

`public/tour.js` shows how a day works on the real screens in six steps: an
enquiry comes in, you answer it, you book a viewing, it becomes a deal, Overview
tells you what is next, and then the one thing to do first.

- It starts by itself on a person's first visit, once per workspace on that
  device. **Profile → Workspace tour** starts it again.
- The wording suits who is looking: working alone, owner or admin, invited
  member, read-only.
- **Skip tour** or Escape leaves at any step. Arrow keys move back and next.
  Following a link or opening a form also ends it.
- The last step points at the getting started list and presses the first
  unfinished item. It also offers example records and feedback.
- The card sits beside what it explains, or along the bottom (the top where more
  shows that way) when there is no room, and the highlight stops short of it.
- Only transform and opacity move. With reduced motion there is a plain fade.

# Send feedback

**Profile → Send feedback** (`public/feedback.js`) shows the whole message
before it leaves, then opens the person's own email app addressed to
sylonsystems@gmail.com, or copies it. It holds the three answers, the version
and the kind of computer. No record is ever added.

# Sylon on your phone

Agency members get a card on Overview (it can be hidden) and **Profile → Sylon
on your phone** (`public/phone.js`): the address, Copy, and how to add it to the
home screen on iPhone and Android. The invitation email says the same in one
line. Just me has no phone access, because its records stay on the computer.
