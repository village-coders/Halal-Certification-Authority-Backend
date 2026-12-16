const mongoose = require("mongoose");

const failedRecipientSchema = new mongoose.Schema(
  {
    email: { type: String, required: true },
    error: { type: String, default: "Delivery failed" },
    attempts: { type: Number, default: 1 },
    failedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const bulkEmailLogSchema = new mongoose.Schema(
  {
    subject: {
      type: String,
      required: true,
      trim: true,
    },
    content: {
      type: String,
      required: true,
    },
    sentBy: {
      adminId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "user",
      },
      adminName: { type: String, default: "" },
      adminEmail: { type: String, default: "" },
    },
    parentJobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "bulkEmailLog",
      default: null,
    },
    status: {
      type: String,
      enum: ["queued", "in_progress", "completed", "partial", "failed"],
      default: "queued",
      index: true,
    },
    totalCount: {
      type: Number,
      required: true,
      default: 0,
    },
    processedCount: {
      type: Number,
      default: 0,
    },
    sentCount: {
      type: Number,
      default: 0,
    },
    failedCount: {
      type: Number,
      default: 0,
    },
    recipients: [{ type: String }],
    sentEmails: [{ type: String }],
    failedRecipients: [failedRecipientSchema],
    startedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

const BulkEmailLog = mongoose.model("bulkEmailLog", bulkEmailLogSchema);

module.exports = BulkEmailLog;
