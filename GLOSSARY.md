# Glossary

**Overlay**: The set of skill folders Kiln hands to every workflow step: the Kiln skills folder plus any extra paths the
user configured.

**Detected skill**: A skill found on the machine outside the overlay, for example in a Claude plugin or the user's Claude
skills folder. Workflows cannot use it until it is copied in.

**Copy-in**: The user-confirmed act of copying a detected skill into the Kiln skills folder so it joins the overlay. The
copy is independent of its source; later source changes are flagged, never applied automatically.

**Built-in workflow**: A workflow that ships with Kiln. It is read-only and its name is reserved.

**User workflow**: A workflow the user keeps in the Kiln folder. It never shares a name with a built-in workflow.

**Duplicate to edit**: The way to change a built-in workflow: make a copy under a new name as a user workflow, then edit
the copy. The copy remembers what it was copied from, and is flagged when that source later changes.

**Skill allowlist**: A per-step list of the overlay skills that step may use. A step without one sees every overlay
skill. An empty one means the step sees none.

**Preamble**: The Kiln-written part of a step's prompt. It may point at a factory body that Kiln appends unchanged at
launch. Only the preamble is editable.

**Prompt reset**: Returning an edited step to the built-in prompt, discarding the user's edited copy.
