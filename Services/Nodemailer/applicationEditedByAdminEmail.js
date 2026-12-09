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

const sendApplicationEditedByAdminEmail = async (
  email,
  clientName,
  applicationNumber,
  applicationId,
  editedByName,
  requestDetails = ""
) => {
  try {
    console.log("📤 Sending application updated notification email to:", email);

    const clientPortalUrl = `${getClientPortalUrl()}/applications`;
    const logoUrl = "https://hdiportal.com/assets/hdiLogo1-CjnI96Er.png";

    const safeClientName = escapeHtml(clientName || "Valued Client");
    const safeAppNo = escapeHtml(applicationNumber || applicationId);
    const safeEditor = escapeHtml(editedByName || "An Administrator");
    const cleanDetails = String(requestDetails ?? "").trim();
    const formattedDetails = cleanDetails ? escapeHtml(cleanDetails).replace(/\n/g, "<br />") : "";

    const plainText = [
      `Dear ${clientName || "Valued Client"},`,
      "",
      `The approved changes to your Halal Certification application ${applicationNumber || applicationId} have now been updated by ${editedByName || "An Administrator"}.`,
      ...(cleanDetails ? ["", "Approved Request Details:", cleanDetails] : []),
      "",
      "This edit request has been marked completed and the application is now re-locked.",
      `View Application: ${clientPortalUrl}`
    ].join("\n");

    const data = await transporter.sendMail({
      from: `HDI <${process.env.EMAIL_USER}>`,
      to: email,
      subject: `✅ Approved Edits Completed — Application ${safeAppNo}`,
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
              The approved changes to your Halal Certification application <strong>${safeAppNo}</strong> have now been updated by <strong>${safeEditor}</strong>.
            </p>

            ${
              formattedDetails
                ? `<div style="background-color: #f8fafc; border-left: 4px solid #64748b; padding: 16px; margin: 20px 0; border-radius: 4px;">
                    <p style="margin: 0 0 8px 0; font-weight: bold; color: #334155;">Approved Request Details:</p>
                    <p style="margin: 0; color: #475569; line-height: 1.6;">${formattedDetails}</p>
                  </div>`
                : ""
            }

            <div style="background-color: #f0fdf4; border-left: 4px solid #00853b; padding: 16px; margin: 24px 0; border-radius: 4px;">
              <p style="margin: 0; font-weight: bold; color: #166534;">Application Re-Locked</p>
              <p style="margin: 6px 0 0 0; color: #15803d;">
                This edit request has been marked completed. Any future administrative edits will require a new approval from you.
              </p>
            </div>

            <div style="text-align: center; margin: 32px 0;">
              <a href="${clientPortalUrl}" style="background-color: #00853b; color: white; padding: 14px 28px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; font-size: 16px;">
                View Application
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

    console.log("📧 Application updated email sent successfully!");
    console.log("Message ID:", data.messageId);
    return data;
  } catch (error) {
    console.error("❌ Error sending application updated email:", error);
    return null;
  }
};

module.exports = sendApplicationEditedByAdminEmail;
