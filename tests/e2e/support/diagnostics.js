function toRegExp(value) {
  return value instanceof RegExp ? value : new RegExp(value);
}

function localPath(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch (_error) {
    return url;
  }
}

function trackPage(page, baseURL) {
  const baseOrigin = new URL(baseURL).origin;
  const consoleErrors = [];
  const pageErrors = [];
  const localRequestFailures = [];
  const externalRequestFailures = [];
  const unexpectedResponses = [];
  const allowedHttpErrors = [
    {
      method: "GET",
      path: /\/api\/v1\/auth\/me$/,
      status: 401,
    },
  ];
  const allowedRequestFailures = [];
  const allowedConsolePatterns = [];

  function isLocal(url) {
    try {
      return new URL(url).origin === baseOrigin;
    } catch (_error) {
      return false;
    }
  }

  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const location = message.location();
    consoleErrors.push({
      text: message.text(),
      url: location && location.url ? location.url : "",
    });
  });

  page.on("pageerror", (error) => {
    pageErrors.push(error && error.message ? error.message : String(error));
  });

  page.on("requestfailed", (request) => {
    const entry = {
      method: request.method(),
      path: localPath(request.url()),
      resourceType: request.resourceType(),
      error: request.failure() ? request.failure().errorText : "unknown",
    };
    if (isLocal(request.url())) {
      localRequestFailures.push(entry);
    } else {
      externalRequestFailures.push(entry);
    }
  });

  page.on("response", (response) => {
    if (!isLocal(response.url())) return;
    const status = response.status();
    if (status < 400) return;
    unexpectedResponses.push({
      method: response.request().method(),
      path: localPath(response.url()),
      status,
    });
  });

  return {
    consoleErrors,
    pageErrors,
    localRequestFailures,
    externalRequestFailures,
    unexpectedResponses,
    allowHttpError(method, path, status) {
      allowedHttpErrors.push({
        method: method.toUpperCase(),
        path: toRegExp(path),
        status,
      });
    },
    allowRequestFailure(method, path) {
      allowedRequestFailures.push({
        method: method.toUpperCase(),
        path: toRegExp(path),
      });
    },
    allowConsole(pattern) {
      allowedConsolePatterns.push(toRegExp(pattern));
    },
    assertClean() {
      const badResponses = unexpectedResponses.filter(
        (entry) =>
          !allowedHttpErrors.some(
            (allowed) =>
              allowed.method === entry.method &&
              allowed.status === entry.status &&
              allowed.path.test(entry.path)
          )
      );

      const badRequestFailures = localRequestFailures.filter(
        (entry) =>
          !allowedRequestFailures.some(
            (allowed) =>
              allowed.method === entry.method && allowed.path.test(entry.path)
          )
      );

      const allowedStatuses = new Set(
        allowedHttpErrors.map((allowed) => String(allowed.status))
      );
      const badConsoleErrors = consoleErrors.filter((entry) => {
        if (
          allowedConsolePatterns.some((pattern) => pattern.test(entry.text))
        ) {
          return false;
        }
        const statusMatch = entry.text.match(
          /^Failed to load resource: the server responded with a status of (\d+)/
        );
        if (statusMatch && allowedStatuses.has(statusMatch[1])) {
          return false;
        }
        return true;
      });

      const problems = [];
      if (pageErrors.length) {
        problems.push(`Unhandled page errors: ${JSON.stringify(pageErrors)}`);
      }
      if (badConsoleErrors.length) {
        problems.push(`Console errors: ${JSON.stringify(badConsoleErrors)}`);
      }
      if (badResponses.length) {
        problems.push(`Unexpected HTTP errors: ${JSON.stringify(badResponses)}`);
      }
      if (badRequestFailures.length) {
        problems.push(
          `Failed local requests: ${JSON.stringify(badRequestFailures)}`
        );
      }
      if (problems.length) {
        throw new Error(`Browser diagnostics failed:\n${problems.join("\n")}`);
      }
    },
  };
}

module.exports = { trackPage };
