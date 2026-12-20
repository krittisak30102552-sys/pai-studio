import { describe, expect, it } from "vitest"
import { getWorkerIdentityError } from "./worker-identity"

const SHA = "863b04563d7e644f740d62e6c7644b07c5e4ab39"

describe("AI Worker build identity", () => {
  it("accepts a worker built from the same version and commit", () => {
    expect(getWorkerIdentityError("1.3.1", SHA, {
      version: "1.3.1",
      buildSha: SHA,
    })).toBeNull()
  })

  it("rejects a worker built from another commit", () => {
    expect(getWorkerIdentityError("1.3.1", SHA, {
      version: "1.3.1",
      buildSha: "885ba0253b16636c54f10beebeb3cf50ddc19421",
    })).toContain("ไม่ตรง")
  })

  it("rejects missing or unknown worker identity", () => {
    expect(getWorkerIdentityError("1.3.1", SHA, null)).toContain("ไม่ได้ส่ง")
    expect(getWorkerIdentityError("1.3.1", SHA, {
      version: "1.3.1",
      buildSha: "unknown",
    })).toContain("ไม่ได้ส่ง")
  })

  it("accepts matching local development builds", () => {
    expect(getWorkerIdentityError("1.3.1", "local", {
      version: "1.3.1",
      buildSha: "local",
    })).toBeNull()
  })
})
