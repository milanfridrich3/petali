  // The form talks to the Petali Cloud through the site (same origin, like Petali ID): /id/api/* is proxied to the backend (see netlify.toml).
  // POST /v1/feedback needs no sign-in. The backend validates everything again, applies rate limits and spam checks, and emails the developer's private mailbox;
  // that address is configured on the server only and never appears on this page.
  const FEEDBACK_ENDPOINT = '/id/api/v1/feedback';
  const SUPPORT_ADDRESS = 'support@alex.lives-in-the.cloud';
  const SOURCES = ['id', 'desktop'];                               // the Windows app and Petali ID open this page with ?from=desktop / ?from=id
  const fromParam = new URLSearchParams(location.search).get('from');
  const SOURCE = SOURCES.indexOf(fromParam) >= 0 ? fromParam : 'website';
  const openedAt = Date.now();                                     // the server ignores forms that were "typed" in less than a moment (bots)

  const form = document.getElementById('feedbackForm');
  const statusMsg = document.getElementById('statusMsg');
  const submitBtn = document.getElementById('submitBtn');
  const messageField = document.getElementById('message');

  const PLACEHOLDERS = {
    bug: "e.g. CPU temperature isn't showing up, even though the app is running fine otherwise...",
    idea: "e.g. It'd be great to see more plant moods — not just healthy, tired and wilting...",
    other: "Anything else on your mind — a question, a thought, general feedback..."
  };
  document.querySelectorAll('input[name="type"]').forEach(input => {
    input.addEventListener('change', () => {
      messageField.placeholder = PLACEHOLDERS[input.value] || '';
    });
  });

  function showError(text) {
    statusMsg.textContent = text;
    statusMsg.className = 'status error';
    statusMsg.style.display = 'block';
    submitBtn.disabled = false;
    submitBtn.textContent = 'Send feedback';
  }
  function describeFailure(status, body) {
    const e = body && body.error ? body.error : {};
    if (status === 400 && e.details && e.details.fields && e.details.fields.length) return e.details.fields[0].message;
    if (status === 422 && e.message) return e.message;
    if (status === 429) return 'You have sent a few messages already. Please try again in a while.';
    return 'That could not be sent right now. Your text is still here, so please try again in a few minutes, or email ' + SUPPORT_ADDRESS + ' directly.';
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending…';
    statusMsg.style.display = 'none';

    const payload = {
      type: (form.querySelector('input[name="type"]:checked') || {}).value || 'other',
      message: messageField.value,
      source: SOURCE,
      website: document.getElementById('website').value,
      elapsedMs: Date.now() - openedAt,
    };
    const email = document.getElementById('email').value.trim();
    if (email) payload.email = email;

    try {
      const res = await fetch(FEEDBACK_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        form.style.display = 'none';
        document.getElementById('successState').style.display = 'block';
        return;
      }
      let body = null;
      try { body = await res.json(); } catch (_) { /* not JSON */ }
      showError(describeFailure(res.status, body));
    } catch (err) {
      showError(describeFailure(0, null));
    }
  });
