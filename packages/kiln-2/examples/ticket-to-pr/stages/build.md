Build what the ticket asks for, with tests. The places for tests in `ticket.criteria` are agreed, so don't ask about them
again. A test for new behavior must fail without your change.

When there is a `bug`, its test fails now. Fix the cause, so that the test passes as it is. Change that test only when it is wrong, and
say why in your summary.

When a review sent the work back, fix every P0 and P1 finding, or say in your summary why it is wrong. When the proof did, make
the criterion that failed hold, and add a test that would have caught it.
