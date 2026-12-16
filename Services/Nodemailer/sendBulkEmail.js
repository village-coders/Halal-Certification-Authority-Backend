const transporter = require("./transporter");
const dotenv = require("dotenv");
dotenv.config();

const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const LINK_STYLE = "color: #00853b; text-decoration: underline; word-break: break-word;";

const buildAnchor = (href, label) =>
  `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" style="${LINK_STYLE}">${escapeHtml(label)}</a>`;

const linkifySegment = (segment) => {
  const tokenRegex = /\[([^\]\n]+)\]\(((?:https?:\/\/|www\.)[^\s<)]+)\)|((?:https?:\/\/|www\.)[^\s<]+)/gi;
  let result = "";
  let lastIndex = 0;
  let match;

  while ((match = tokenRegex.exec(segment)) !== null) {
    if (match.index > lastIndex) {
      result += escapeHtml(segment.slice(lastIndex, match.index)).replace(/\n/g, "<br/>");
    }

    if (match[1] !== undefined && match[2] !== undefined) {
      const label = match[1];
      const rawUrl = match[2];
      const href = /^www\./i.test(rawUrl) ? `https://${rawUrl}` : rawUrl;
      result += buildAnchor(href, label);
    } else if (match[3] !== undefined) {
      let cleanUrl = match[3];
      let trailing = "";
      while (/[.,;:!?\])]$/.test(cleanUrl)) {
        const lastChar = cleanUrl.slice(-1);
        if (lastChar === ")" && (cleanUrl.match(/\(/g) || []).length >= (cleanUrl.match(/\)/g) || []).length) {
          break;
        }
        if (lastChar === "]" && (cleanUrl.match(/\[/g) || []).length >= (cleanUrl.match(/\]/g) || []).length) {
          break;
        }
        trailing = lastChar + trailing;
        cleanUrl = cleanUrl.slice(0, -1);
      }

      if (cleanUrl) {
        const href = /^www\./i.test(cleanUrl) ? `https://${cleanUrl}` : cleanUrl;
        result += buildAnchor(href, cleanUrl) + escapeHtml(trailing);
      } else {
        result += escapeHtml(match[3]);
      }
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < segment.length) {
    result += escapeHtml(segment.slice(lastIndex)).replace(/\n/g, "<br/>");
  }

  return result;
};

const formatBulkEmailContent = (rawContent) => {
  const text = String(rawContent ?? "");
  const anchorRegex = /<a\b[^>]*>[\s\S]*?<\/a>/gi;
  let formatted = "";
  let lastIndex = 0;
  let match;

  while ((match = anchorRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      formatted += linkifySegment(text.slice(lastIndex, match.index));
    }
    formatted += match[0];
    lastIndex = anchorRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    formatted += linkifySegment(text.slice(lastIndex));
  }

  return formatted;
};

const DEFAULT_MAX_RETRIES = 4;
const MAX_RETRY_DELAY_MS = 60000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getJitterMs = () => 250 + Math.floor(Math.random() * 500);

const isRetryableEmailError = (err) => {
  if (!err) return false;

  const status = err.statusCode ?? err.status ?? err.responseCode;
  const code = String(err.graphErrorCode || err.code || "").toLowerCase();
  const msg = String(err.graphErrorMessage || err.message || "").toLowerCase();

  // Permanent failures must fail fast without retrying
  if (code.includes("invalidrecipient") || msg.includes("invalidrecipient")) {
    return false;
  }
  if (status === 400 || status === 403 || status === 404) {
    return false;
  }

  if (err.isRetryable === true) {
    return true;
  }
  if (status === 429 || status === 401 || status === 408 || (status >= 500 && status < 600)) {
    return true;
  }
  if (
    code.includes("applicationthrottled") ||
    code.includes("mailboxconcurrency") ||
    msg.includes("applicationthrottled") ||
    msg.includes("mailboxconcurrency") ||
    msg.includes("too many requests") ||
    msg.includes("(429)")
  ) {
    return true;
  }

  const netCode = String(err.code || "").toUpperCase();
  if (["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "ENOTFOUND"].includes(netCode)) {
    return true;
  }
  if (msg.includes("fetch failed") || msg.includes("network") || msg.includes("socket hang up")) {
    return true;
  }

  return false;
};

const computeRetryDelayMs = (err, attempt) => {
  const retryAfterMs = Number(err?.retryAfterMs) || 0;
  if (retryAfterMs > 0) {
    return Math.min(Math.max(retryAfterMs, 2000) + getJitterMs(), MAX_RETRY_DELAY_MS);
  }
  return Math.min(3000 * Math.pow(2, attempt) + getJitterMs(), MAX_RETRY_DELAY_MS);
};

const formatFriendlyError = (err) => {
  if (!err) return "Failed to send email";
  if (err.graphErrorCode && err.graphErrorMessage) {
    return `${err.graphErrorCode}: ${err.graphErrorMessage}`;
  }
  return err.graphErrorMessage || err.message || "Failed to send email";
};

const sendSingleWithRetry = async (recipient, mailPayload, maxRetries) => {
  const fromAddress = `HDI <${process.env.EMAIL_USER}>`;
  let attempts = 0;

  while (attempts <= maxRetries) {
    attempts += 1;
    try {
      const info = await transporter.sendMail({
        from: fromAddress,
        to: recipient,
        subject: mailPayload.subject,
        text: mailPayload.text,
        html: mailPayload.html,
      });
      return {
        email: recipient,
        success: true,
        messageId: info?.messageId,
        attempts,
      };
    } catch (err) {
      const canRetry = attempts <= maxRetries && isRetryableEmailError(err);
      if (canRetry) {
        const waitMs = computeRetryDelayMs(err, attempts - 1);
        console.warn(
          `⏳ Retrying bulk email to ${recipient} (attempt ${attempts + 1}/${maxRetries + 1}) in ${waitMs}ms — ${formatFriendlyError(err)}`
        );
        await sleep(waitMs);
        continue;
      }

      const friendlyError = formatFriendlyError(err);
      console.error(`❌ Failed to send bulk email to ${recipient}:`, err?.message || friendlyError);
      return {
        email: recipient,
        success: false,
        error: friendlyError,
        attempts,
      };
    }
  }

  return {
    email: recipient,
    success: false,
    error: "Exceeded maximum retry attempts",
    attempts,
  };
};

const sendBulkEmail = async (emails, subject, content, options = {}) => {
  try {
    const recipientList = Array.isArray(emails) ? emails : [];
    console.log(`📤 Sending bulk email to ${recipientList.length} recipients`);

    const logoUrl = "https://hdiportal.com/assets/hdiLogo1-CjnI96Er.png";
    const formattedContent = formatBulkEmailContent(content);

    const htmlContent = `
        <div style="font-family: Arial, sans-serif; font-size: 16px; color: #333; line-height: 1.6; padding: 20px; background-color: #f9fafb;">
          <div style="max-width: 600px; margin: auto; background: #ffffff; border: 1px solid #e0e0e0; border-radius: 10px; padding: 30px;">
            
            <header style="text-align: center; margin-bottom: 24px;">
              <a href="https://halalcert.com.ng" target="_blank" style="text-decoration: none;">
                <img loading="lazy" src="${logoUrl}" alt="HDI Logo" style="max-width: 150px; height: auto; margin-bottom: 12px;" />
              </a>
              <h2 style="color: #00853b; margin: 0; font-size: 20px; font-weight: bold;">HDI</h2>
            </header>

            <div style="color: #333; line-height: 1.6;">
              ${formattedContent}
            </div>

            <p style="margin-top: 32px; margin-bottom: 0;">
              Best regards,<br />
              <strong>The Halal Team</strong><br />
              HDI
            </p>

            <hr style="border: none; border-top: 1px solid #eee; margin: 30px 0 20px 0;" />
            <footer style="text-align: center; font-size: 13px; color: #666; line-height: 1.5;">
              <p style="margin: 4px 0; font-weight: bold; color: #333;">The HDI Team</p>
              <p style="margin: 4px 0;">Website: <a href="https://halalcert.com.ng" style="color: #00853b; text-decoration: none;">halalcert.com.ng</a></p>
              <p style="margin: 4px 0;">Email: <a href="mailto:support@halalcert.com.ng" style="color: #00853b; text-decoration: none;">support@halalcert.com.ng</a></p>
            </footer>
          </div>
        </div>
      `;

    const parsedEnvDelay = parseInt(process.env.BULK_EMAIL_DELAY_MS, 10);
    const delayMs =
      options.delayMs !== undefined && options.delayMs !== null
        ? Math.max(0, Number(options.delayMs) || 0)
        : recipientList.length > 5
          ? !Number.isNaN(parsedEnvDelay) && parsedEnvDelay >= 0
            ? parsedEnvDelay
            : 2100
          : 250;

    const parsedEnvRetries = parseInt(process.env.BULK_EMAIL_MAX_RETRIES, 10);
    const maxRetries =
      options.maxRetries !== undefined && options.maxRetries !== null
        ? Math.max(0, Number(options.maxRetries) || 0)
        : !Number.isNaN(parsedEnvRetries) && parsedEnvRetries >= 0
          ? parsedEnvRetries
          : DEFAULT_MAX_RETRIES;

    const mailPayload = {
      subject,
      text: String(content || ""),
      html: htmlContent,
    };

    const results = [];
    let sentCount = 0;
    let failedCount = 0;

    // Send strictly sequentially with pacing so we respect Exchange Online's
    // 30 msgs/min and 4-concurrent-requests/mailbox limits while preserving
    // concurrency headroom for transactional portal emails.
    for (let i = 0; i < recipientList.length; i++) {
      const recipient = recipientList[i];
      const startedAt = Date.now();

      const result = await sendSingleWithRetry(recipient, mailPayload, maxRetries);
      results.push(result);

      if (result.success) {
        sentCount += 1;
      } else {
        failedCount += 1;
      }

      if (typeof options.onProgress === "function") {
        try {
          await options.onProgress({
            ...result,
            index: i,
            processedCount: i + 1,
            sentCount,
            failedCount,
            totalCount: recipientList.length,
          });
        } catch (progressErr) {
          console.error("Bulk email onProgress error:", progressErr?.message || progressErr);
        }
      }

      if (i < recipientList.length - 1 && delayMs > 0) {
        const elapsed = Date.now() - startedAt;
        const remainingWait = delayMs - elapsed;
        if (remainingWait > 0) {
          await sleep(remainingWait);
        }
      }
    }

    console.log(`📧 Bulk email delivery complete: ${sentCount} sent successfully, ${failedCount} failed.`);
    return results;
  } catch (error) {
    console.error("Bulk Email Error:", error);
    throw error;
  }
};

module.exports = sendBulkEmail;
module.exports.formatBulkEmailContent = formatBulkEmailContent;
module.exports.isRetryableEmailError = isRetryableEmailError;
