// Controllers/certificateController.js
const Certificate = require('../Models/certificate');
const productModel = require('../Models/product');
const applicationModel = require('../Models/application');
const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');
const certificateModel = require('../Models/certificate');
const userModel = require('../Models/user');
const sendCertificateIssuedEmail = require('../Services/Nodemailer/certificateIssuedEmail');
const { sendRenewalReminderEmail } = require('../Services/Nodemailer/sendRenewalReminderEmail');
const { Readable } = require('stream');
const { getGridFSBucket } = require('../Config/connectToDb');
const getCompanyMemberEmails = require('../Utils/getCompanyMemberEmails');


// Get all certificates
const checkAndStatusSync = async () => {
    try {
        const now = new Date();
        const ninetyDaysFromNow = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);

        // Fetch all active renewal applications
        const activeRenewals = await applicationModel.find({
            category: "Renewal Application",
            status: { $nin: ["Issued", "Rejected", "Expired", "Active", "Expiring Soon", "Certified", "Cancelled"] }
        }).select('_id renewedCertificateId renewedApplicationId companyId branchId');

        const renewedCertIdSet = new Set();
        const renewedAppIdSet = new Set();
        const legacyRenewalBranchKeys = new Set();

        activeRenewals.forEach(app => {
            if (app.renewedCertificateId) {
                renewedCertIdSet.add(app.renewedCertificateId.toString());
            }
            if (app.renewedApplicationId) {
                renewedAppIdSet.add(app.renewedApplicationId.toString());
            }
            if (!app.renewedCertificateId && !app.renewedApplicationId && app.companyId && app.branchId) {
                legacyRenewalBranchKeys.add(`${app.companyId}_${app.branchId.toString()}`);
            }
        });

        // Find all certificates that are not Inactive, Revoked, or Suspended
        // (Includes Expired and Expiring Soon so those under active renewal transition to Renewal)
        const certificates = await certificateModel.find({
            status: { $nin: ['Inactive', 'Revoked', 'Suspended'] },
        }).sort({ createdAt: -1 });

        for (const cert of certificates) {
            const certIdStr = cert._id.toString();
            const certAppIdStr = cert.applicationId ? cert.applicationId.toString() : null;
            const certBranchKey = cert.companyId && cert.branchId ? `${cert.companyId}_${cert.branchId.toString()}` : null;

            const isUnderRenewal = renewedCertIdSet.has(certIdStr) || 
                                   (certAppIdStr && renewedAppIdSet.has(certAppIdStr)) ||
                                   (certBranchKey && legacyRenewalBranchKeys.has(certBranchKey));

            let newStatus = cert.status;

            if (isUnderRenewal) {
                newStatus = 'Renewal';
            } else {
                if (cert.expiryDate < now) {
                    newStatus = 'Expired';
                } else if (cert.expiryDate <= ninetyDaysFromNow) {
                    newStatus = 'Expiring Soon';
                } else {
                    newStatus = 'Active';
                }
            }

            if (newStatus !== cert.status) {
                cert.status = newStatus;
                await cert.save();

                // Sync the associated application status if applicable
                if (cert.applicationId && ['Active', 'Expiring Soon', 'Expired'].includes(newStatus)) {
                    await applicationModel.findByIdAndUpdate(cert.applicationId, {
                      status: newStatus
                    });
                }
            }
        }
    } catch (error) {
        console.error('Error in checkAndStatusSync:', error);
    }
};

const getCertificates = async (req, res, next) => {
  try {
    await checkAndStatusSync();
    const { status } = req.query;
    const companyId = req.user?.registrationNo;

    const filter = {};
    if (req.user?.role !== 'admin' && req.user?.role !== 'super admin' && companyId) filter.companyId = companyId;
    if (status) filter.status = status;

    
    const certificates = await certificateModel.find(filter)
      .sort({ createdAt: -1 })
      .populate('applicationId', 'applicationNumber category')
      .populate('branchId', 'branchName address city state');

    const companyIds = certificates.map(cert => cert.companyId);

    const companies = await userModel.find({
      registrationNo: { $in: companyIds }
    });

    const companyMap = {};
    companies.forEach(c => {
      companyMap[c.registrationNo] = c.companyName;
    });

    const allCertificates = certificates.map(cert => ({
      ...cert.toObject(),
      companyName: companyMap[cert.companyId] || null,
    }));

    res.json(allCertificates);
  } catch (error) {
    console.log(error);
    next(error)
  }
};

// Get single certificate
const getCertificate = async (req, res, next) => {
  try {
    const certificate = await certificateModel.findById(req.params.id)
      .sort({ createdAt: -1 })
      .populate('applicationId', 'applicationNumber category description')
      .populate('branchId', 'branchName address city state contactName contactNumber email webAddress');
    // .populate('product', 'name category status');

    if (!certificate) {
      return res.status(404).json({ message: 'Certificate not found' });
    }

    res.json(certificate);
  } catch (error) {
    console.log(error)
    next(error)
  }
};

// Generate certificate from accepted application
const generateCertificate = async (req, res, next) => {
  try {
    const { id } = req.params;

    // Find the accepted application  
    const application = await applicationModel.findById(id);
    if (!application) {
      return res.status(404).json({ message: 'Application not found' });
    }

    if (application.status.toLocaleLowerCase() !== 'accepted') {
      return res.status(400).json({ message: 'Application must be accepted to generate certificate' });
    }

    // Check if certificate already exists
    const existingCertificate = await certificateModel.findOne({
      applicationId: application._id
    });

    if (existingCertificate) {
      return res.status(400).json({ message: 'Certificate already exists for this application' });
    }

    // Generate certificate number
    const year = new Date().getFullYear();
    const count = await certificateModel.countDocuments({
      issueDate: { $gte: new Date(`${year}-01-01`), $lt: new Date(`${year + 1}-01-01`) }
    });
    const certificateNumber = `CERT-${year}-${String(count + 1).padStart(3, '0')}`;

    // Calculate expiry date (1 year from approval)
    const issueDate = new Date();
    const expiryDate = new Date(issueDate);
    expiryDate.setFullYear(expiryDate.getFullYear() + 1);

    const products = await productModel.find({ applicationId: application._id })
    console.log(products)

    // Preserve Ad-On lineage when generating certificate for an Ad-On renewal
    let resolvedCertificateType = application.category;
    if (application.category === 'Renewal Application') {
      let isAdOnRenewal = application.description?.toLowerCase().includes('ad-on') || false;
      if (!isAdOnRenewal && application.renewedCertificateId) {
        const prevCert = await certificateModel.findById(application.renewedCertificateId).select('certificateType remarks applicationId');
        if (prevCert?.certificateType?.toLowerCase().includes('ad-on') || prevCert?.remarks?.toLowerCase().includes('ad-on')) {
          isAdOnRenewal = true;
        } else if (prevCert?.applicationId) {
          const prevApp = await applicationModel.findById(prevCert.applicationId).select('type category');
          if (prevApp?.type === 'Ad-On' || prevApp?.category?.toLowerCase().includes('ad-on')) {
            isAdOnRenewal = true;
          }
        }
      }
      if (!isAdOnRenewal && application.renewedApplicationId) {
        const prevApp = await applicationModel.findById(application.renewedApplicationId).select('type category description');
        if (prevApp?.type === 'Ad-On' || prevApp?.category?.toLowerCase().includes('ad-on') || prevApp?.description?.toLowerCase().includes('ad-on')) {
          isAdOnRenewal = true;
        }
      }
      if (isAdOnRenewal) {
        resolvedCertificateType = 'Ad-On Renewal';
      }
    }

    // Create certificate
    const certificate = new certificateModel({
      certificateNumber,
      certificateType: resolvedCertificateType,
      standard: 'ISO 22000:2018',
      status: 'Active',
      product: [...products],
      issueDate,
      expiryDate,
      applicationId: application._id,
      companyId: application.companyId,
      branchId: application.branchId,
      generatedBy: "Admin"
    });

    const company = await userModel.findOne({ registrationNo: application.companyId })
    if (!company) {
      return res.status(404).json({ message: "company not found" })
    }

    await certificate.save();

    // Generate PDF and save to GridFS
    const pdfFileId = await generateCertificatePDF(certificate);

    // Update certificate with PDF file ID
    certificate.pdfFileId = pdfFileId;
    await certificate.save();

    // Update application status
    application.status = 'Issued';
    await application.save();

    const getCompanyMemberEmails = require('../Utils/getCompanyMemberEmails');
    const memberEmails = await getCompanyMemberEmails(company.registrationNo);
    const recipientEmails = memberEmails.length > 0 ? memberEmails : (company.email ? [company.email] : []);
    if (recipientEmails.length > 0) {
      await sendCertificateIssuedEmail(recipientEmails, company.companyName, application.applicationNumber, certificate.certificateNumber);
    }

    res.status(201).json({
      ...certificate.toObject(),
      pdfDownloadUrl: `/api/certificates/download/${certificate._id}`
    });
  } catch (error) {
    console.log(error)
    next(error)
  }
};

// Download certificate PDF from GridFS
const downloadCertificate = async (req, res, next) => {
  try {
    const certificate = await certificateModel.findById(req.params.id);

    if (!certificate) {
      return res.status(404).json({ message: 'Certificate not found' });
    }

    // Authorization check: Only admin or the certificate owner can download
    const isAdmin = req.user.role === 'admin' || req.user.role === 'super admin';
    const isOwner = req.user.registrationNo === certificate.companyId;

    if (!isAdmin && !isOwner) {
      return res.status(403).json({ message: 'You do not have permission to download this certificate' });
    }

    // Check if PDF exists in GridFS (new system: pdfFileIds array)
    if (certificate.pdfFileIds && certificate.pdfFileIds.length > 0) {
      const bucket = getGridFSBucket();
      const fileId = certificate.pdfFileIds[0]; // Download the first PDF
      const downloadStream = bucket.openDownloadStream(fileId);

      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${certificate.certificateNumber}.pdf"`,
      });

      downloadStream.pipe(res);

      downloadStream.on('error', (error) => {
        console.error('Download error:', error);
        res.status(500).json({ message: 'Failed to download certificate from storage' });
      });
      return;
    }

    // Check if PDF exists in GridFS (old system: single pdfFileId)
    if (certificate.pdfFileId) {
      const bucket = getGridFSBucket();
      const downloadStream = bucket.openDownloadStream(certificate.pdfFileId);

      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${certificate.certificateNumber}.pdf"`,
      });

      downloadStream.pipe(res);

      downloadStream.on('error', (error) => {
        console.error('Download error:', error);
        res.status(500).json({ message: 'Failed to download certificate from storage' });
      });
      return;
    }

    // Fallback: Check if pdfPath exists
    if (certificate.pdfPath) {
      // If it's a full URL (external storage), redirect to it
      if (certificate.pdfPath.startsWith('http')) {
        return res.redirect(certificate.pdfPath);
      }

      // If it's a local file path
      const absolutePath = path.isAbsolute(certificate.pdfPath) 
        ? certificate.pdfPath 
        : path.join(process.cwd(), certificate.pdfPath);

      if (fs.existsSync(absolutePath)) {
        return res.download(absolutePath, `${certificate.certificateNumber}.pdf`);
      }
    }

    return res.status(404).json({ message: 'Certificate PDF file not found' });

  } catch (error) {
    console.log(error)
    next(error)
  }
};

// Renew certificate
const renewCertificate = async (req, res, next) => {
  try {
    const { certificateId } = req.params;

    const certificate = await certificateModel.findById(certificateId);
    if (!certificate) {
      return res.status(404).json({ message: 'Certificate not found' });
    }

    // Create new certificate for renewal
    const year = new Date().getFullYear();
    const count = await applicationModel.countDocuments({
      issueDate: { $gte: new Date(`${year}-01-01`), $lt: new Date(`${year + 1}-01-01`) }
    });
    const prefix = req.user.companyName.split(' ')[0].charAt(2).toUpperCase();
    const newCertificateNumber = `CERT-${prefix}-${year}-${String(count + 1).padStart(3, '0')}`;

    // Calculate new dates
    const issueDate = new Date();
    const expiryDate = new Date(issueDate);
    expiryDate.setFullYear(expiryDate.getFullYear() + 1);

    // Create new certificate
    const newCertificate = new certificateModel({
      certificateNumber: newCertificateNumber,
      certificateType: certificate.certificateType,
      standard: certificate.standard,
      status: 'Pending',
      product: certificate.product,
      issueDate,
      expiryDate,
      applicationId: certificate.applicationId,
      companyId: certificate.companyId,
      generatedBy: 'System',
      remarks: `Renewal of ${certificate.certificateNumber}`
    });

    await newCertificate.save();

    // Update old certificate status
    certificate.status = 'Expired';
    await certificate.save();

    res.json({
      message: 'Certificate renewal initiated',
      certificate: newCertificate
    });
  } catch (error) {
    console.log(error)
    next(error)
  }
};

// Get expiring certificates
const getExpiringCertificates = async (req, res, next) => {
  try {
    const { companyId, days = 30, generatePDF = 'false' } = req.query;

    const dateThreshold = new Date();
    dateThreshold.setDate(dateThreshold.getDate() + parseInt(days));

    const filter = {
      expiryDate: { $lte: dateThreshold, $gte: new Date() },
      status: 'Active'
    };

    if (companyId) filter.companyId = companyId;

    const certificates = await certificateModel.find(filter)
      .sort({ expiryDate: 1 })
      .populate('applicationId', 'applicationNumber')
      .populate('companyId', 'name')
    // .populate('product', 'name');

    // If PDF not requested, return data only
    if (generatePDF === 'false') {
      return res.json(certificates);
    }

    // Generate and save PDF report to GridFS
    const pdfFileId = await generateExpiringCertificatesPDF(certificates, parseInt(days));

    res.json({
      certificates: certificates,
      reportId: pdfFileId,
      downloadUrl: `/api/certificates/reports/download/${pdfFileId}`,
      message: 'Report generated successfully'
    });

  } catch (error) {
    console.log(error)
    next(error)
  }
};

// NEW: Helper function to generate expiring certificates PDF report
const generateExpiringCertificatesPDF = async (certificates, daysThreshold) => {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margin: 50,
        compress: true
      });

      const pdfChunks = [];
      doc.on('data', chunk => pdfChunks.push(chunk));

      doc.on('end', async () => {
        try {
          const pdfBuffer = Buffer.concat(pdfChunks);
          const bucket = getGridFSBucket();

          const fileName = `expiring-certificates-${Date.now()}.pdf`;
          const uploadStream = bucket.openUploadStream(fileName, {
            contentType: 'application/pdf',
            metadata: {
              reportType: 'expiring_certificates',
              daysThreshold: daysThreshold,
              certificateCount: certificates.length,
              generatedAt: new Date()
            }
          });

          const readableStream = new Readable();
          readableStream.push(pdfBuffer);
          readableStream.push(null);

          readableStream.pipe(uploadStream)
            .on('error', reject)
            .on('finish', () => {
              resolve(uploadStream.id);
            });

        } catch (error) {
          reject(error);
        }
      });

      // PDF Content
      doc.fontSize(20).text('Expiring Certificates Report', { align: 'center' });
      doc.moveDown();
      doc.fontSize(12).text(`Generated on: ${new Date().toLocaleDateString()}`, { align: 'center' });
      doc.text(`Certificates expiring within ${daysThreshold} days: ${certificates.length}`, { align: 'center' });
      doc.moveDown(2);

      certificates.forEach((cert, index) => {
        const daysLeft = Math.ceil((cert.expiryDate - new Date()) / (1000 * 60 * 60 * 24));

        doc.fontSize(10)
          .text(`${index + 1}. ${cert.certificateNumber}`)
          .text(`   Product: ${cert.product?.name || 'N/A'}`)
          .text(`   Company: ${cert.companyId?.name || 'N/A'}`)
          .text(`   Expiry Date: ${cert.expiryDate.toLocaleDateString()}`)
          .text(`   Days Remaining: ${daysLeft}`)
          .moveDown();
      });

      doc.end();

    } catch (error) {
      reject(error);
    }
  });
};

// UPDATED: Helper function to generate certificate PDF and save to GridFS
const generateCertificatePDF = async (certificate) => {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margin: 50,
        compress: true
      });

      const pdfChunks = [];
      doc.on('data', chunk => pdfChunks.push(chunk));

      doc.on('end', async () => {
        try {
          const pdfBuffer = Buffer.concat(pdfChunks);
          const bucket = getGridFSBucket();

          const uploadStream = bucket.openUploadStream(
            `${certificate.certificateNumber}.pdf`,
            {
              contentType: 'application/pdf',
              metadata: {
                certificateNumber: certificate.certificateNumber,
                certificateId: certificate._id,
                companyId: certificate.companyId,
                generatedAt: new Date()
              }
            }
          );

          const readableStream = new Readable();
          readableStream.push(pdfBuffer);
          readableStream.push(null);

          readableStream.pipe(uploadStream)
            .on('error', reject)
            .on('finish', () => {
              resolve(uploadStream.id);
            });

        } catch (error) {
          reject(error);
        }
      });

      // Add certificate content
      doc.fontSize(28).text('CERTIFICATE OF COMPLIANCE', { align: 'center' });
      doc.moveDown();
      doc.fontSize(16).text('This certifies that', { align: 'center' });
      doc.moveDown();
      doc.fontSize(22).text(certificate.product, { align: 'center' });
      doc.moveDown();
      doc.fontSize(16).text('complies with', { align: 'center' });
      doc.moveDown();
      doc.fontSize(20).text(certificate.standard, { align: 'center' });
      doc.moveDown(2);

      // Add certificate details
      doc.fontSize(12);
      doc.text(`Certificate Number: ${certificate.certificateNumber}`);
      doc.text(`Certificate Type: ${certificate.certificateType}`);
      doc.text(`Issue Date: ${certificate.issueDate.toLocaleDateString()}`);
      doc.text(`Expiry Date: ${certificate.expiryDate.toLocaleDateString()}`);
      doc.text(`Status: ${certificate.status}`);
      doc.moveDown(2);

      // Add footer
      doc.fontSize(10).text('This certificate is electronically generated and valid without signature.', { align: 'center' });

      doc.end();

    } catch (error) {
      reject(error);
    }
  });
};

// NEW: Download report from GridFS
const downloadCertificateReport = async (req, res, next) => {
  try {
    const { fileId } = req.params;
    const bucket = getGridFSBucket();

    // Find file metadata
    const files = await bucket.find({ _id: fileId }).toArray();
    if (files.length === 0) {
      return res.status(404).json({ message: 'Report not found' });
    }

    const file = files[0];
    const downloadStream = bucket.openDownloadStream(fileId);

    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${file.filename}"`,
    });

    downloadStream.pipe(res);

    downloadStream.on('error', (error) => {
      console.error('Download error:', error);
      res.status(500).json({ message: 'Failed to download report' });
    });

  } catch (error) {
    console.log(error);
    next(error);
  }
};

// NEW: Cleanup old PDFs (optional maintenance)
const cleanupOldPDFs = async (daysOld = 90) => {
  try {
    const bucket = getGridFSBucket();
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - daysOld);

    const oldFiles = await bucket.find({
      'metadata.generatedAt': { $lt: cutoffDate }
    }).toArray();

    for (const file of oldFiles) {
      await bucket.delete(file._id);
      console.log(`Cleaned up old PDF: ${file.filename}`);
    }

    console.log(`Cleaned up ${oldFiles.length} old PDF files`);
  } catch (error) {
    console.error('Cleanup error:', error);
  }
};

// Run cleanup periodically (optional)
// Run cleanup periodically (optional)
// setInterval(() => cleanupOldPDFs(), 7 * 24 * 60 * 60 * 1000); // Weekly

// Send renewal reminder
const sendRenewalReminder = async (req, res, next) => {
    try {
        const { id } = req.params;
        const certificate = await certificateModel.findById(id).populate('companyId');
        
        if (!certificate) {
            return res.status(404).json({ message: 'Certificate not found' });
        }

        if (certificate.status !== 'Expired' && certificate.status !== 'Expiring Soon') {
            return res.status(400).json({ message: 'Reminder can only be sent for expired or expiring soon certificates' });
        }

        const company = await userModel.findOne({ registrationNo: certificate.companyId });
        if (!company) {
             return res.status(404).json({ message: 'Company details not found for this certificate' });
        }

        const isExpired = certificate.status === 'Expired';

        // Send reminder to all company members
        const memberEmails = await getCompanyMemberEmails(certificate.companyId);
        const recipients = memberEmails.length > 0 ? memberEmails : (company.email ? [company.email] : []);

        if (recipients.length === 0) {
            return res.status(400).json({ message: 'No valid email recipients found for this company' });
        }

        await sendRenewalReminderEmail(
            recipients,
            company.companyName || company.fullName,
            certificate.certificateNumber,
            certificate.expiryDate,
            isExpired
        );

        res.status(200).json({ message: 'Reminder email sent successfully' });

    } catch (error) {
        console.log(error);
        next(error);
    }
};

module.exports = {
  getCertificates,
  getCertificate,
  generateCertificate,
  downloadCertificate,
  renewCertificate,
  getExpiringCertificates,
  downloadCertificateReport,
  cleanupOldPDFs,
  checkAndStatusSync,
  sendRenewalReminder
};