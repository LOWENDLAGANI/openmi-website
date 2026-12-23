import assert from "node:assert/strict";
import test from "node:test";
import errorReports from "../api/error-reports.js";

test("error reports are private to the admin session", async () => {
  for (const method of ["GET", "PATCH"]) {
    const res = {
      headers: {},
      setHeader(name, value) {
        this.headers[name] = value;
      },
      end(raw) {
        this.body = JSON.parse(raw);
      },
    };

    await errorReports({ method, headers: {} }, res);

    assert.equal(res.statusCode, 401);
    assert.match(res.body.error, /passphrase|required/i);
  }
});
