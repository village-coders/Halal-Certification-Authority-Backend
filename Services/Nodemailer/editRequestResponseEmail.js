const transporter = require("./transporter");
const dotenv = require("dotenv");
const { getAdminPortalUrl } = require("../../Utils/urlHelper");
dotenv.config();

const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const sendEditRequestResponseEmail = async (
  email,
  companyName,
  applicationNumber,
  applicationId,
  decision,
  rejectionReason = ""
) => {
  try {
    console.log("📤 Sending application edit request response email to:", email);

    const adminUrl = `${getAdminPortalUrl()}/applications`;
    const logoUrl = "https://hdiportal.com/assets/hdiLogo1-CjnI96Er.png";

    const isApproved = decision === "approved";
    const safeCompany = escapeHtml(companyName || "Client");
    const safeAppNo = escapeHtml(applicationNumber || applicationId);
    const safeReason = escapeHtml(rejectionReason).replace(/\n/g, "<br />");

    const data = await transporter.sendMail({
      from: `HDI <${process.env.EMAIL_USER}>`,
      to: email,
      subject: `${isApproved ? "✅ Edit Request Approved" : "❌ Edit Request Rejected"} — ${safeCompany} (${safeAppNo})`,
      html: `
        <div style="font-family: Arial, sans-serif; font-size: 16px; color: #333; line-height: 1.6; padding: 20px; background-color: #f9fafb;">
          <div style="max-width: 600px; margin: auto; background: #ffffff; border: 1px solid #e0e0e0; border-radius: 10px; padding: 30px;">
            
            <header style="text-align: center; margin-bottom: 24px;">
              <a href="https://halalcert.com.ng" target="_blank" style="text-decoration: none;">
                <img loading="lazy" src="${logoUrl}" alt="HDI Logo" style="max-width: 150px; height: auto; margin-bottom: 12px;" />
              </a>
              <h2 style="color: #00853b; margin: 0; font-size: 20px; font-weight: bold;">HDI</h2>
            </header>

            <p style="font-size: 16px;">Hello <strong>Admin</strong>,</p>

            <p>
              <strong>${safeCompany}</strong> has <strong>${isApproved ? "approved" : "rejected"}</strong> the edit request for Halal Certification application <strong>${safeAppNo}</strong>.
            </p>

            ${
              isApproved
                ? `<div style="background-color: #f0fdf4; border-left: 4px solid #00853b; padding: 16px; margin: 24px 0; border-radius: 4px;">
                    <p style="margin: 0; font-weight: bold; color: #166534;">Ready to Edit</p>
                    <p style="margin: 6px 0 0 0; color: #15803d;">
                      You can now log in to the Admin Portal and edit the submitted application details.
                    </p>
                  </div>`
                : `<div style="background-color: #fef2f2; border-left: 4px solid #dc2626; padding: 16px; margin: 24px 0; border-radius: 4px;">
                    <p style="margin: 0; font-weight: bold; color: #991b1b;">Request Rejected by Client</p>
                    ${
                      safeReason
                        ? `<p style="margin: 6px 0 0 0; color: #b91c1c;"><strong>Reason:</strong> ${safeReason}</p>`
                        : `<p style="margin: 6px 0 0 0; color: #b91c1c;">No specific reason was provided.</p>`
                    }
                  </div>`
            }

            <div style="text-align: center; margin: 32px 0;">
              <a href="${adminUrl}" style="background-color: #00853b; color: white; padding: 14px 28px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; font-size: 16px;">
                Open Admin Applications
              </a>
            </div>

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

    console.log("📧 Edit request response email sent successfully!");
    console.log("Message ID:", data.messageId);
    return data;
  } catch (error) {
    console.error("❌ Error sending edit request response email:", error);
    return null;
  }
};

module.exports = sendEditRequestResponseEmail;
