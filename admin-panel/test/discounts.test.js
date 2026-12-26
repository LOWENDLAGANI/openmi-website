import assert from "node:assert/strict";
import test from "node:test";
import discounts from "../api/discounts.js";

test("pricing discounts are private to the admin session", async () => {
  for (const method of ["GET", "POST"]) {
    const res = {
      headers: {},
      setHeader(name, value) {
        this.headers[name] = value;
      },
      end(raw) {
        this.body = JSON.parse(raw);
      },
    };

    await discounts({ method, headers: {} }, res);

    assert.equal(res.statusCode, 401);
    assert.match(res.body.error, /passphrase|required/i);
  }
});
