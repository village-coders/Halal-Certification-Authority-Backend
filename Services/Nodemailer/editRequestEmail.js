const transporter = require("./transporter");
const dotenv = require("dotenv");
const { getClientPortalUrl } = require("../../Utils/urlHelper");
dotenv.config();

const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const sendEditRequestEmail = async (
  email,
  clientName,
  applicationNumber,
  applicationId,
  requestedByName,
  details,
  branchName = "",
  requestedAt = new Date()
) => {
  try {
    console.log("📤 Sending application edit request email to:", email);

    const baseClientUrl = getClientPortalUrl();
    const actionUrl = `${baseClientUrl}/applications?action=edit_request&appId=${encodeURIComponent(
      String(applicationId)
    )}`;
    const logoUrl = "https://hdiportal.com/assets/hdiLogo1-CjnI96Er.png";

    const cleanDetails = String(details ?? "").trim() || "No details provided.";
    const formattedDetails = escapeHtml(cleanDetails).replace(/\n/g, "<br />");
    const safeClientName = escapeHtml(clientName || "Valued Client");
    const safeAppNo = escapeHtml(applicationNumber || applicationId);
    const safeRequester = escapeHtml(requestedByName || "An Administrator");
    const safeBranch = branchName ? escapeHtml(branchName) : "";
    const formattedDate = escapeHtml(
      new Date(requestedAt || Date.now()).toLocaleString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      })
    );

    const plainText = [
      `Dear ${clientName || "Valued Client"},`,
      "",
      `${requestedByName || "An Administrator"} from HDI has requested your permission to edit submitted details on your Halal Certification application ${applicationNumber || applicationId}.`,
      branchName ? `Manufacturing Facility: ${branchName}` : null,
      `Requested Date: ${new Date(requestedAt || Date.now()).toLocaleString("en-GB")}`,
      "",
      "Edit Request Details:",
      cleanDetails,
      "",
      `Review and accept/reject this request here: ${actionUrl}`
    ]
      .filter((line) => line !== null)
      .join("\n");

    const data = await transporter.sendMail({
      from: `HDI <${process.env.EMAIL_USER}>`,
      to: email,
      subject: `📝 Application Edit Request — ${applicationNumber || applicationId}`,
      text: plainText,
      html: `
        <div style="font-family: Arial, sans-serif; font-size: 16px; color: #333; line-height: 1.6; padding: 20px; background-color: #f9fafb;">
          <div style="max-width: 600px; margin: auto; background: #ffffff; border: 1px solid #e0e0e0; border-radius: 10px; padding: 30px;">
            
            <header style="text-align: center; margin-bottom: 24px;">
              <a href="https://halalcert.com.ng" target="_blank" style="text-decoration: none;">
                <img loading="lazy" src="${logoUrl}" alt="HDI Logo" style="max-width: 150px; height: auto; margin-bottom: 12px;" />
              </a>
              <h2 style="color: #00853b; margin: 0; font-size: 20px; font-weight: bold;">HDI</h2>
            </header>

            <p style="font-size: 16px;">Dear <strong>${safeClientName}</strong>,</p>

            <p>The Halal Team wishes you continued success in your business endeavors.</p>

            <p>
              <strong>${safeRequester}</strong> from HDI has requested your permission to edit submitted details on your Halal Certification application <strong>${safeAppNo}</strong>.
            </p>

            <table style="width: 100%; border-collapse: collapse; margin: 20px 0; font-size: 14px;">
              <tr>
                <td style="padding: 10px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: bold; width: 38%;">Application Number</td>
                <td style="padding: 10px; border: 1px solid #e5e7eb;">${safeAppNo}</td>
              </tr>
              ${
                safeBranch
                  ? `<tr>
                      <td style="padding: 10px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: bold;">Manufacturing Facility</td>
                      <td style="padding: 10px; border: 1px solid #e5e7eb;">${safeBranch}</td>
                    </tr>`
                  : ""
              }
              <tr>
                <td style="padding: 10px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: bold;">Requested By</td>
                <td style="padding: 10px; border: 1px solid #e5e7eb;">${safeRequester}</td>
              </tr>
              <tr>
                <td style="padding: 10px; border: 1px solid #e5e7eb; background-color: #f9fafb; font-weight: bold;">Request Date</td>
                <td style="padding: 10px; border: 1px solid #e5e7eb;">${formattedDate}</td>
              </tr>
            </table>

            <div style="background-color: #fffbeb; border-left: 4px solid #d97706; padding: 16px; margin: 24px 0; border-radius: 4px;">
              <p style="margin: 0 0 8px 0; font-weight: bold; color: #92400e;">Edit Request Details:</p>
              <p style="margin: 0; color: #78350f; line-height: 1.6;">
                ${formattedDetails}
              </p>
            </div>

            <p>
              No edits can be made by our team until you review and accept this request on your HDI Portal. If you do not agree with the requested changes, you may reject the request and optionally provide a reason.
            </p>

            <div style="text-align: center; margin: 32px 0;">
              <a href="${actionUrl}" style="background-color: #00853b; color: white; padding: 14px 28px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; font-size: 16px;">
                Review Edit Request
              </a>
            </div>

            <p>
              If you require any assistance, please feel free to contact <a href="mailto:support@halalcert.com.ng" style="color: #00853b; text-decoration: none; font-weight: bold;">support@halalcert.com.ng</a> for support.
            </p>

            <p style="margin-top: 32px; margin-bottom: 0;">
              Kind regards,<br />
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
      `,
    });

    console.log("📧 Edit request email sent successfully!");
    console.log("Message ID:", data.messageId);
    return data;
  } catch (error) {
    console.error("❌ Error sending edit request email:", error);
    return null;
  }
};

module.exports = sendEditRequestEmail;
