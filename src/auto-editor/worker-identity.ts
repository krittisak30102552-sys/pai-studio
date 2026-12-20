export interface WorkerIdentity {
  version?: string | null
  buildSha?: string | null
}

export function getWorkerIdentityError(
  expectedVersion: string,
  expectedBuildSha: string,
  received: WorkerIdentity | null | undefined,
): string | null {
  if (!received) return "AI Worker ไม่ได้ส่งข้อมูลยืนยันเวอร์ชัน"
  if (!received.version || received.version !== expectedVersion) {
    return "เวอร์ชันของ AI Worker ไม่ตรงกับหน้าเว็บไซต์"
  }
  if (!received.buildSha || received.buildSha === "unknown") {
    return "AI Worker ไม่ได้ส่ง Build ID ที่ตรวจสอบได้"
  }
  if (received.buildSha.toLowerCase() !== expectedBuildSha.toLowerCase()) {
    return "Build ของ AI Worker ไม่ตรงกับหน้าเว็บไซต์"
  }
  if (
    expectedBuildSha !== "local" &&
    !/^[a-f0-9]{40}$/i.test(received.buildSha)
  ) {
    return "Build ID ของ AI Worker ไม่ใช่ Commit SHA เต็ม"
  }
  return null
}
