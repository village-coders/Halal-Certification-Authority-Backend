const BulkEmailLog = require("../../Models/bulkEmailLog");
const sendBulkEmail = require("./sendBulkEmail");

const pendingJobIds = [];
let activeJobId = null;
let isDraining = false;

const resolveFinalStatus = (sentCount, failedCount) => {
  if (failedCount === 0) return "completed";
  if (sentCount > 0) return "partial";
  return "failed";
};

const runBulkEmailJob = async (jobId) => {
  const idStr = String(jobId);
  const job = await BulkEmailLog.findById(idStr);
  if (!job) return null;

  const alreadyProcessed = new Set([
    ...(job.sentEmails || []).map((e) => String(e).toLowerCase()),
    ...(job.failedRecipients || []).map((f) => String(f.email).toLowerCase()),
  ]);

  const remaining = (job.recipients || []).filter(
    (email) => email && !alreadyProcessed.has(String(email).toLowerCase())
  );

  await BulkEmailLog.findByIdAndUpdate(idStr, {
    $set: {
      status: "in_progress",
      startedAt: job.startedAt || new Date(),
    },
  });

  try {
    if (remaining.length > 0) {
      await sendBulkEmail(remaining, job.subject, job.content, {
        onProgress: async (progress) => {
          const update = progress.success
            ? {
                $inc: { processedCount: 1, sentCount: 1 },
                $push: { sentEmails: progress.email },
              }
            : {
                $inc: { processedCount: 1, failedCount: 1 },
                $push: {
                  failedRecipients: {
                    email: progress.email,
                    error: progress.error || "Delivery failed",
                    attempts: progress.attempts || 1,
                    failedAt: new Date(),
                  },
                },
              };

          await BulkEmailLog.findByIdAndUpdate(idStr, update);
        },
      });
    }

    const updated = await BulkEmailLog.findById(idStr);
    if (!updated) return null;

    const finalStatus = resolveFinalStatus(updated.sentCount, updated.failedCount);
    updated.status = finalStatus;
    updated.completedAt = new Date();
    await updated.save();
    return updated;
  } catch (err) {
    console.error(`Bulk email job ${idStr} failed unexpectedly:`, err);
    const current = await BulkEmailLog.findById(idStr);
    if (!current) return null;

    current.status = current.sentCount > 0 ? "partial" : "failed";
    current.completedAt = new Date();
    await current.save();
    return current;
  }
};

const drainQueue = async () => {
  if (isDraining) return;
  isDraining = true;

  try {
    while (pendingJobIds.length > 0) {
      const nextId = pendingJobIds.shift();
      activeJobId = nextId;
      try {
        await runBulkEmailJob(nextId);
      } catch (err) {
        console.error(`Error running queued bulk email job ${nextId}:`, err);
      } finally {
        activeJobId = null;
      }
    }
  } finally {
    isDraining = false;
    if (pendingJobIds.length > 0) {
      setImmediate(drainQueue);
    }
  }
};

const isJobActiveOrQueued = (jobId) => {
  const idStr = String(jobId);
  return activeJobId === idStr || pendingJobIds.includes(idStr);
};

const enqueueBulkEmailJob = (jobId) => {
  const idStr = String(jobId);
  if (!isJobActiveOrQueued(idStr)) {
    pendingJobIds.push(idStr);
  }
  setImmediate(drainQueue);
};

module.exports = {
  runBulkEmailJob,
  enqueueBulkEmailJob,
  isJobActiveOrQueued,
};
