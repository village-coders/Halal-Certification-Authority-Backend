const transporter = require("./transporter");
const dotenv = require("dotenv");
const { getClientPortalUrl } = require("../../Utils/urlHelper");
dotenv.config();

/**
 * Sends an email to the client when auditors are assigned and prep documents are ready.
 *
 * @param {string} email - Client's email address.
 * @param {string} clientName - Name of the client/company.
 * @param {string} applicationId - Application ID/Number.
 */
const auditorsAssignedEmail = async (email, clientName, applicationId) => {
  try {
    console.log("📤 Sending auditors assigned email to:", email);

    const clientPortalUrl = `${getClientPortalUrl()}/audits`;
    const logoUrl = "https://hdiportal.com/assets/hdiLogo1-CjnI96Er.png";

    const data = await transporter.sendMail({
      from: `HDI <${process.env.EMAIL_USER}>`,
      to: email,
      subject: `👥 Auditors Assigned — Application ${applicationId}`,
      html: `
        <div style="font-family: Arial, sans-serif; font-size: 16px; color: #333; line-height: 1.6; padding: 20px; background-color: #f9fafb;">
          <div style="max-width: 600px; margin: auto; background: #ffffff; border: 1px solid #e0e0e0; border-radius: 10px; padding: 30px;">
            
            <header style="text-align: center; margin-bottom: 24px;">
              <a href="https://halalcert.com.ng" target="_blank" style="text-decoration: none;">
                <img loading="lazy" src="${logoUrl}" alt="HDI Logo" style="max-width: 150px; height: auto; margin-bottom: 12px;" />
              </a>
              <h2 style="color: #00853b; margin: 0; font-size: 20px; font-weight: bold;">HDI</h2>
            </header>

            <p style="font-size: 16px;">Dear <strong>${clientName}</strong>,</p>

            <p>The Halal Team wishes you continued success in your business endeavors.</p>

            <p>
              We are writing to provide you with an update on your Halal Certification application <strong>${applicationId}</strong>.
            </p>

            <div style="background-color: #f0fdf4; border-left: 4px solid #00853b; padding: 16px; margin: 24px 0; border-radius: 4px;">
              <p style="margin: 0; font-weight: bold; color: #166534; font-size: 17px;">Auditors Assigned</p>
              <p style="margin: 6px 0 0 0; color: #15803d;">
                Auditors have been assigned to your audit session, and the audit preparation documents are now available.
              </p>
              <p style="margin: 8px 0 0 0; color: #15803d; font-weight: bold;">
                Next Step: <span style="font-weight: normal;">Please log in to your HDI Portal to view and download the audit preparation documents. To arrange the transportation and pick-up of the auditors, kindly contact the Administrative Secretary at 08139143986 or via email at <a href="mailto:support@halalcert.com.ng" style="color: #00853b; text-decoration: underline;">support@halalcert.com.ng</a> to make the necessary arrangements.</span>
              </p>
            </div>

            <div style="background-color: #fef2f2; border: 1px solid #fca5a5; border-left: 5px solid #dc2626; padding: 14px 16px; margin: 24px 0; border-radius: 6px;">
              <p style="margin: 0; color: #b91c1c; font-size: 13.5px; font-weight: bold; line-height: 1.5;">
                NOTE: Adequate transportation and accommodation (for audit exceeding one day), and other logistics will be borne and provided by the auditee during an audit exercise.
              </p>
            </div>

            <p>
              You can track the progress of your application and view updates through your dashboard.
            </p>

            <div style="text-align: center; margin: 32px 0;">
              <a href="${clientPortalUrl}" style="background-color: #00853b; color: white; padding: 14px 28px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; font-size: 16px;">
                View Progress
              </a>
            </div>

            <p>
              If you have any questions or require assistance, please do not hesitate to contact <a href="mailto:support@halalcert.com.ng" style="color: #00853b; text-decoration: none; font-weight: bold;">support@halalcert.com.ng</a> for support.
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

    console.log("📧 Auditors assigned email sent successfully!");
    console.log("Message ID:", data.messageId);
    return data;
  } catch (error) {
    console.error("❌ Error sending auditors assigned email:", error);
    return null;
  }
};

module.exports = auditorsAssignedEmail;
