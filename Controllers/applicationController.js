const applicationModel = require('../Models/application');
const userModel = require('../Models/user');
const notificationModel = require('../Models/notification');
const auditModel = require('../Models/audit');
const invoiceModel = require('../Models/invoice');
const certificateModel = require('../Models/certificate');
const productModel = require('../Models/product');
const { checkAndStatusSync } = require('./certificateController');
const sendAuditScheduledEmail = require('../Services/Nodemailer/auditScheduledEmail');
const sendVerificationEmail = require('../Services/Nodemailer/sendVerificationEmail');
const sendTrackingUpdateEmail = require('../Services/Nodemailer/trackingUpdateEmail');
const newApplicationEmail = require('../Services/Nodemailer/newApplicationEmail');
const applicationSubmittedEmail = require('../Services/Nodemailer/applicationSubmittedEmail');
const applicationAcceptedEmail = require('../Services/Nodemailer/applicationAcceptedEmail');
const auditDatesProposedEmail = require('../Services/Nodemailer/auditDatesProposedEmail');
const auditorsAssignedEmail = require('../Services/Nodemailer/auditorsAssignedEmail');
const auditCompletedEmail = require('../Services/Nodemailer/auditCompletedEmail');
const ncFlaggedEmail = require('../Services/Nodemailer/ncFlaggedEmail');
const ncClosedEmail = require('../Services/Nodemailer/ncClosedEmail');
const ncRejectedEmail = require('../Services/Nodemailer/ncRejectedEmail');
const sentToShariaBoardEmail = require('../Services/Nodemailer/sentToShariaBoardEmail');
const finalAuditReportUploadedEmail = require('../Services/Nodemailer/finalAuditReportUploadedEmail');
const applicationSuccessfulEmail = require('../Services/Nodemailer/applicationSuccessfulEmail');
const certificateIssuedEmail = require('../Services/Nodemailer/certificateIssuedEmail');
const invoiceIssuedEmail = require('../Services/Nodemailer/invoiceIssuedEmail');
const paymentReceivedEmail = require('../Services/Nodemailer/paymentReceivedEmail');
const sendEditRequestEmail = require('../Services/Nodemailer/editRequestEmail');
const sendEditRequestResponseEmail = require('../Services/Nodemailer/editRequestResponseEmail');
const sendApplicationEditedByAdminEmail = require('../Services/Nodemailer/applicationEditedByAdminEmail');

const { getGridFSBucket } = require('../Config/connectToDb');
const { Readable } = require('stream');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const PDFDocument = require('pdfkit');
const getCompanyMemberEmails = require('../Utils/getCompanyMemberEmails');
const { buildFileUrl } = require('../Utils/urlHelper');

const getCompanyRecipients = async (registrationNo, fallbackUser) => {
    if (!registrationNo) return fallbackUser?.email ? [fallbackUser.email] : [];
    const emails = await getCompanyMemberEmails(registrationNo);
    return emails.length > 0 ? emails : (fallbackUser?.email ? [fallbackUser.email] : []);
};

const submissionLocks = new Map();

const extractIdempotencyKey = (req) => {
    const raw = req.body?.idempotencyKey || req.headers?.['x-idempotency-key'];
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === 'undefined' || trimmed === 'null') return undefined;
    return trimmed;
};

const withSubmissionLock = async (lockKey, fn) => {
    const prev = submissionLocks.get(lockKey) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.then(() => undefined, () => undefined);
    submissionLocks.set(lockKey, tail);
    try {
        return await run;
    } finally {
        if (submissionLocks.get(lockKey) === tail) {
            submissionLocks.delete(lockKey);
        }
    }
};

// Configure multer for process file uploads (20MB limit)
const processUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

const uploadFileToGridFS = async (req, fileObj, applicationId, stepNum = 1, subStep = 0, convertToPdf = false) => {
    const bucket = getGridFSBucket('applicationFiles');

    if (convertToPdf && fileObj.mimetype.startsWith('image/')) {
        return new Promise((resolve, reject) => {
            try {
                const doc = new PDFDocument({ autoFirstPage: false });
                let chunks = [];
                doc.on('data', chunk => chunks.push(chunk));
                doc.on('end', () => {
                    const pdfBuffer = Buffer.concat(chunks);
                    const finalName = `app-${applicationId}-${Date.now()}-${fileObj.originalname.split('.')[0]}.pdf`;
                    const uploadStream = bucket.openUploadStream(finalName, {
                        contentType: 'application/pdf',
                        metadata: { applicationId, step: stepNum, subStep }
                    });
                    const bufferStream = new Readable();
                    bufferStream.push(pdfBuffer);
                    bufferStream.push(null);
                    bufferStream.pipe(uploadStream)
                        .on('error', reject)
                        .on('finish', () => resolve({
                            id: uploadStream.id,
                            path: `/api/files/${uploadStream.id}`
                        }));
                });

                const img = doc.openImage(fileObj.buffer);
                doc.addPage({ size: [img.width, img.height] });
                doc.image(img, 0, 0);
                doc.end();
            } catch (e) {
                reject(e);
            }
        });
    }

    const filename = `app-${applicationId}-${Date.now()}-${fileObj.originalname}`;
    const uploadStream = bucket.openUploadStream(filename, {
        contentType: fileObj.mimetype,
        metadata: {
            applicationId,
            step: stepNum,
            subStep
        }
    });

    const bufferStream = new Readable();
    bufferStream.push(fileObj.buffer);
    bufferStream.push(null);

    await new Promise((resolve, reject) => {
        bufferStream.pipe(uploadStream)
            .on('error', reject)
            .on('finish', resolve);
    });

    const fileId = uploadStream.id;
    return {
        id: fileId,
        path: `/api/files/${fileId}`
    };
};

// Get all applications
const getApplications = async (req, res) => {
    const query = req.query
    const company = req.user

    try {
        await checkAndStatusSync();
        let build = {}
        if (query.status) {
            build.status = query.status
        }
        if (query.category) {
            build.category = query.category
        }

        // Ownership check: Non-admins only see their own applications
        if (req.user.role !== "admin" && req.user.role !== "super admin") {
            if (!company.registrationNo) {
                return res.status(400).json({ message: "Registration number missing from user profile" });
            }
            build.companyId = company.registrationNo;
        }

        const applications = await applicationModel.find(build).sort({ createdAt: -1 }).populate('company', 'companyName registrationNo email phone companyContact contact address lga city state country').populate('branchId')
        res.json(applications);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Get single application
const getApplication = async (req, res) => {
    try {
        await checkAndStatusSync();
        const application = await applicationModel.findById(req.params.id).populate('company', 'companyName registrationNo email phone companyContact contact address lga city state country').populate('branchId')
        if (!application) {
            return res.status(404).json({ message: 'Application not found' });
        }

        // Ownership check
        if (req.user.role !== "admin" && req.user.role !== "super admin" && application.companyId !== req.user.registrationNo) {
            return res.status(403).json({ message: 'Access denied. You do not own this application.' });
        }

        // Auto-heal legacy premature advance to step 7 if audit session is still ongoing
        if (application.processStep === 7 && (application.processData?.audit?.subStep || 0) < 5 && !application.processData?.shariaBoardSentAt) {
            application.processStep = 6;
            await applicationModel.findByIdAndUpdate(application._id, { processStep: 6 });
        }

        const cert = await certificateModel.findOne({ applicationId: req.params.id }).sort({ createdAt: -1 });
        const appObj = application.toObject();

        // Ensure company has the latest address/details from the parent company record
        if (appObj.companyId && (!appObj.company || !appObj.company.address)) {
            const parentCompany = await userModel.findOne({ registrationNo: appObj.companyId, isUnderCompany: false })
                .select('companyName registrationNo email phone companyContact contact address lga city state country')
                .lean();
            if (parentCompany) {
                appObj.company = { ...(appObj.company || {}), ...parentCompany };
            }
        }

        // Fall back to populated branchId when manufacturingFacility fields are empty
        if (appObj.branchId && typeof appObj.branchId === 'object') {
            const mfg = appObj.manufacturingFacility || {};
            const hasMfgData = Object.values(mfg).some(v => typeof v === 'string' ? v.trim() !== '' : Boolean(v));
            if (!hasMfgData) {
                appObj.manufacturingFacility = {
                    companyName: appObj.branchId.branchName || '',
                    address: appObj.branchId.address || '',
                    localGovtArea: appObj.branchId.lga || '',
                    city: appObj.branchId.city || '',
                    state: appObj.branchId.state || '',
                    country: appObj.branchId.country || '',
                    plantContact: appObj.branchId.contactName || '',
                    positionTitle: appObj.branchId.positionTitle || '',
                    telephoneNo: appObj.branchId.contactNumber || '',
                    emailAddress: appObj.company?.email || '',
                    webAddress: appObj.branchId.webAddress || '',
                    governmentPlantCode: appObj.branchId.governmentPlantCode || ''
                };
            }
        }

        if (cert) {
            appObj.certificate = {
                _id: cert._id,
                certificateNumber: cert.certificateNumber,
                status: cert.status,
                expiryDate: cert.expiryDate,
                issueDate: cert.issueDate,
                pdfPaths: cert.pdfPaths,
                labelPaths: cert.labelPaths
            };
        }

        res.json(appObj);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Create application
const createApplication = async (req, res) => {
    const id = req.user.id
    const { category, branchId } = req.body

    if (!branchId) {
        return res.status(400).json({ message: 'Branch selection is required' });
    }

    try {
        // Always use the parent company's data when a sub-user creates an application
        const companyId = req.companyOwnerId || id;
        const company = await userModel.findById(companyId);

        if (!company) {
            return res.status(404).json({ message: 'Company account not found.' });
        }

        // Verify branch exists and belongs to company (use companyOwnerId for sub-users)
        const branchOwner = req.companyOwnerId || id;
        const branch = await require("../Models/branch").findOne({ _id: branchId, companyId: branchOwner });
        if (!branch) {
            return res.status(400).json({ message: 'Invalid branch selected' });
        }

        const idempotencyKey = extractIdempotencyKey(req);
        const lockKey =
            category === 'Ad-On Application' || category === 'Ad-On'
                ? `addon:${company.registrationNo}:${branchId}`
                : category === 'Renewal Application'
                    ? `renewal:${company.registrationNo}:${branchId}:${req.body.renewedCertificateId || req.body.renewedApplicationId || 'branch'}`
                    : `initial:${company.registrationNo}:${branchId}`;

        const lockResult = await withSubmissionLock(lockKey, async () => {
            if (idempotencyKey) {
                const existingByKey = await applicationModel.findOne({
                    idempotencyKey,
                    company: company._id
                });
                if (existingByKey) {
                    return { deduplicated: true, application: existingByKey };
                }
            }

            // Check application eligibility & duplicate in-progress applications
            if (category === 'Ad-On Application' || category === 'Ad-On') {
                // 1. Verify that this branch has at least one existing (non-rejected) application (ongoing or certified) or certificate
                const branchAppIds = await applicationModel.find({ branchId: branchId }).distinct('_id');
                const hasExistingApp = await applicationModel.findOne({
                    branchId: branchId,
                    status: { $ne: "Rejected" }
                });
                const hasCertificate = await certificateModel.findOne({
                    $or: [
                        { branchId: branchId },
                        { applicationId: { $in: branchAppIds } }
                    ],
                    status: { $in: ["Active", "Expiring Soon", "Expired", "Renewal"] }
                });

                if (!hasExistingApp && !hasCertificate) {
                    return {
                        errorStatus: 400,
                        errorPayload: {
                            message: `This site (${branch.branchName}) does not have an existing application yet. Please submit an Initial Certification application for this site first.`
                        }
                    };
                }

                // 2. Check if an active Ad-On application is already in progress for this branch
                const existingAdOn = await applicationModel.findOne({
                    companyId: company.registrationNo,
                    branchId: branchId,
                    category: { $in: ["Ad-On Application", "Ad-On"] },
                    status: { $nin: ["Issued", "Rejected", "Expired"] }
                });

                if (existingAdOn) {
                    return {
                        errorStatus: 400,
                        errorPayload: {
                            message: `An active Ad-On application is already in progress for this branch (${branch.branchName}).`
                        }
                    };
                }
            } else if (category === 'Renewal Application') {
                const { renewedCertificateId, renewedApplicationId } = req.body;
                const inactiveRenewalStatuses = ["Issued", "Rejected", "Expired", "Active", "Expiring Soon", "Certified", "Cancelled"];

                if (renewedCertificateId) {
                    const existingRenewal = await applicationModel.findOne({
                        companyId: company.registrationNo,
                        renewedCertificateId: renewedCertificateId,
                        category: "Renewal Application",
                        status: { $nin: inactiveRenewalStatuses }
                    });

                    if (existingRenewal) {
                        return {
                            errorStatus: 400,
                            errorPayload: {
                                message: `An active renewal application is already in progress for this certificate.`
                            }
                        };
                    }
                } else if (renewedApplicationId) {
                    const existingRenewal = await applicationModel.findOne({
                        companyId: company.registrationNo,
                        renewedApplicationId: renewedApplicationId,
                        category: "Renewal Application",
                        status: { $nin: inactiveRenewalStatuses }
                    });

                    if (existingRenewal) {
                        return {
                            errorStatus: 400,
                            errorPayload: {
                                message: `An active renewal application is already in progress for this application.`
                            }
                        };
                    }
                } else {
                    const totalBranchCerts = await certificateModel.countDocuments({
                        companyId: company.registrationNo,
                        branchId: branchId,
                        status: { $in: ["Active", "Expiring Soon", "Expired", "Renewal"] }
                    });
                    const activeRenewals = await applicationModel.countDocuments({
                        companyId: company.registrationNo,
                        branchId: branchId,
                        category: "Renewal Application",
                        status: { $nin: inactiveRenewalStatuses }
                    });

                    if (totalBranchCerts > 0 && activeRenewals >= totalBranchCerts) {
                        return {
                            errorStatus: 400,
                            errorPayload: {
                                message: `All certificates for this branch (${branch.branchName}) already have active renewal applications in progress.`
                            }
                        };
                    } else if (totalBranchCerts === 0 && activeRenewals > 0) {
                        return {
                            errorStatus: 400,
                            errorPayload: {
                                message: `An active renewal application is already in progress for this branch (${branch.branchName}).`
                            }
                        };
                    }
                }
            } else {
                // Check if there is an active initial application for this branch
                const existingApplication = await applicationModel.findOne({
                    branchId: branchId,
                    category: { $nin: ['Renewal Application', 'Ad-On Application', 'Ad-On'] },
                    status: { $nin: ["Rejected", "Expired"] }
                });

                if (existingApplication) {
                    return {
                        errorStatus: 400,
                        errorPayload: {
                            message: `An initial application already exists for this site (${branch.branchName}). To certify additional products for this site, please apply for an Ad-On Application.`
                        }
                    };
                }

                // Also check if there is an existing certificate for this branch
                const branchAppIds = await applicationModel.find({ branchId: branchId }).distinct('_id');
                const existingCert = await certificateModel.findOne({
                    $or: [
                        { branchId: branchId },
                        { applicationId: { $in: branchAppIds } }
                    ],
                    status: { $in: ["Active", "Expiring Soon", "Expired", "Renewal"] }
                });

                if (existingCert) {
                    return {
                        errorStatus: 400,
                        errorPayload: {
                            message: `This site (${branch.branchName}) is already certified. To certify additional products for this site, please apply for an Ad-On Application.`
                        }
                    };
                }
            }

            // Generate application number & type
            const timestamp = Date.now().toString().slice(-8);
            const prefix = company.companyName?.slice(0, 2).toUpperCase();

            let applicationNumber;
            let appType = "New";
            if (category === 'Renewal Application') {
                applicationNumber = `${prefix}REN-${timestamp}`;
                appType = "Renewal";
            } else if (category === 'Ad-On Application' || category === 'Ad-On') {
                applicationNumber = `${prefix}ADD-${timestamp}`;
                appType = "Ad-On";
            } else {
                applicationNumber = `${prefix}-APP-${timestamp}`;
                appType = "New";
            }

            // Process foodSafetyPrograms if it's a string
            let foodSafetyPrograms = req.body.foodSafetyPrograms;
            if (typeof foodSafetyPrograms === 'string') {
                foodSafetyPrograms = foodSafetyPrograms.split(',').filter(p => p.trim() !== '');
            }

            // Process productList (supports JSON array string, array, or comma-separated string)
            let productList = req.body.productList;
            if (typeof productList === 'string') {
                const trimmedList = productList.trim();
                if (trimmedList.startsWith('[')) {
                    try {
                        productList = JSON.parse(trimmedList);
                    } catch {
                        productList = trimmedList.split(',');
                    }
                } else {
                    productList = trimmedList.split(',');
                }
            }
            productList = Array.isArray(productList)
                ? productList.map(p => String(p).trim()).filter(Boolean)
                : [];

            // Process geographicMarkets if it's a string
            let geographicMarkets = req.body.geographicMarkets;
            if (typeof geographicMarkets === 'string') {
                geographicMarkets = geographicMarkets.split(',').filter(m => m.trim() !== '');
            }

            // Helper function for safe JSON parsing
            const safeParse = (data) => {
                if (!data) return {};
                if (typeof data !== 'string') return data;
                try {
                    return JSON.parse(data);
                } catch (e) {
                    throw new Error(`Invalid JSON format in field: ${data}`);
                }
            };

            // Handle JSON fields safely
            const manufacturingFacility = safeParse(req.body.manufacturingFacility);
            const additionalFacilities = req.body.additionalFacilities ?
                (typeof req.body.additionalFacilities === 'string' ? JSON.parse(req.body.additionalFacilities) : req.body.additionalFacilities)
                : [];
            const packagingPlant = safeParse(req.body.packagingPlant);
            const authorizedBy = safeParse(req.body.authorizedBy);
            const primaryContact = safeParse(req.body.primaryContact);

            const applicationData = {
                ...req.body,
                type: appType,
                applicationNumber,
                companyId: company.registrationNo,
                company: company._id,
                requestedDate: req.body.requestedDate || new Date(),
                foodSafetyPrograms,
                productList,
                geographicMarkets,
                manufacturingFacility,
                additionalFacilities,
                packagingPlant,
                authorizedBy,
                primaryContact,
                renewedCertificateId: req.body.renewedCertificateId || undefined,
                renewedApplicationId: req.body.renewedApplicationId || undefined
            };
            if (idempotencyKey) {
                applicationData.idempotencyKey = idempotencyKey;
            } else {
                delete applicationData.idempotencyKey;
            }

            // Validate required fields
            if (!applicationData.primaryContact || !applicationData.primaryContact.name || !applicationData.primaryContact.email || !applicationData.primaryContact.positionTitle || !applicationData.primaryContact.telephoneNo) {
                return {
                    errorStatus: 400,
                    errorPayload: {
                        message: 'All Primary Contact fields (Name, Email, Position/Title, and Phone Number) are required and compulsory'
                    }
                };
            }

            if (!req.files || !req.files['rawMaterialsDocument'] || req.files['rawMaterialsDocument'].length === 0) {
                return {
                    errorStatus: 400,
                    errorPayload: {
                        message: 'List of raw materials document is compulsory'
                    }
                };
            }

            if (!applicationData.hasAppliedBefore) {
                return {
                    errorStatus: 400,
                    errorPayload: {
                        message: 'Has the company ever applied for Halal certification previously? is required'
                    }
                };
            }

            if (!applicationData.hasBeenSupervisedBefore) {
                return {
                    errorStatus: 400,
                    errorPayload: {
                        message: 'Has the factory ever been supervised before? is required'
                    }
                };
            }

            if (!applicationData.foodSafetyPrograms || applicationData.foodSafetyPrograms.length === 0) {
                return {
                    errorStatus: 400,
                    errorPayload: {
                        message: 'Please state all food safety programs implemented at the factory'
                    }
                };
            }

            // Clear agency fields if answer is "no"
            if (applicationData.hasAppliedBefore === 'no') {
                applicationData.previousHalalAgency = '';
            }

            if (applicationData.hasBeenSupervisedBefore === 'no') {
                applicationData.supervisingHalalAgency = '';
            }

            try {
                const application = new applicationModel(applicationData);
                const savedApplication = await application.save();
                return { deduplicated: false, application: savedApplication, productList };
            } catch (saveErr) {
                if (saveErr.code === 11000 && idempotencyKey && saveErr.keyPattern?.idempotencyKey) {
                    const existingByKey = await applicationModel.findOne({
                        idempotencyKey,
                        company: company._id
                    });
                    if (existingByKey) {
                        return { deduplicated: true, application: existingByKey };
                    }
                }
                throw saveErr;
            }
        });

        if (lockResult.errorStatus) {
            return res.status(lockResult.errorStatus).json(lockResult.errorPayload);
        }

        if (lockResult.deduplicated) {
            return res.status(200).json(lockResult.application);
        }

        const savedApplication = lockResult.application;
        const applicationNumber = savedApplication.applicationNumber;
        const productList = lockResult.productList;

        // Upload documents if they exist
        const fileFields = ['mancapDocument', 'nafdacDocument', 'cacDocument', 'companyProfileDocument', 'rawMaterialsDocument'];
        let filesUpdated = false;

        if (req.files) {
            for (const field of fileFields) {
                if (req.files[field] && req.files[field].length > 0) {
                    const uploaded = await uploadFileToGridFS(req, req.files[field][0], savedApplication._id.toString(), 1, 0, false);
                    savedApplication[field] = uploaded.path;
                    filesUpdated = true;
                }
            }
            if (filesUpdated) {
                await savedApplication.save();
            }
        }

        // If this is a renewal application, mark the old certificate as Renewal
        if (category === 'Renewal Application') {
            try {
                if (savedApplication.renewedCertificateId) {
                    await certificateModel.findByIdAndUpdate(savedApplication.renewedCertificateId, {
                        status: 'Renewal'
                    });
                } else if (savedApplication.renewedApplicationId) {
                    await certificateModel.updateMany(
                        { applicationId: savedApplication.renewedApplicationId },
                        { status: 'Renewal' }
                    );
                } else if (savedApplication.branchId) {
                    await certificateModel.updateMany(
                        {
                            companyId: savedApplication.companyId,
                            branchId: savedApplication.branchId,
                            status: { $nin: ['Inactive', 'Revoked'] }
                        },
                        { status: 'Renewal' }
                    );
                }
            } catch (certErr) {
                console.error('Failed to update certificate status to Renewal on submission:', certErr);
            }
        }

        try {
            const notification = new notificationModel({
                title: 'New Application',
                message: `${company.companyName || company.fullName} submitted a new application (${applicationNumber})`,
                forAdmin: true,
                companyId: company._id
            });
            await notification.save();
        } catch (err) {
            console.error('Failed to create notification', err);
        }

        // Notify ALL admins and super admins by email
        try {
            const allAdmins = await userModel.find({
                role: { $in: ['admin', 'super admin'] }
            }).select('email');
            const adminEmails = allAdmins.map(a => a.email).filter(Boolean);
            if (adminEmails.length > 0) {
                newApplicationEmail(
                    adminEmails,
                    company.companyName || company.fullName || 'A Client',
                    applicationNumber,
                    category,
                    savedApplication._id
                ).catch(err => console.error('Failed to send new application admin email:', err));
            }
        } catch (err) {
            console.error('Failed to fetch admins for new application email:', err);
        }

        // Notify ALL company members by email (parent + sub-users)
        if (company && company.email) {
            const getCompanyMemberEmails = require('../Utils/getCompanyMemberEmails');
const { buildFileUrl } = require('../Utils/urlHelper');
            getCompanyMemberEmails(company.registrationNo).then(memberEmails => {
                const recipients = memberEmails.length > 0 ? memberEmails : [company.email];
                applicationSubmittedEmail(
                    recipients,
                    company.companyName || company.fullName || 'Valued Client',
                    applicationNumber,
                    category
                ).catch(err => console.error('Failed to send application submission email to company:', err));
            }).catch(err => console.error('Failed to get company member emails:', err));
        }

        // Helper to scope renewal product cleanup strictly to the renewed application/branch (preserving Ad-On & other applications' products)
        const cleanupRenewedProducts = async () => {
            if (savedApplication.renewedApplicationId) {
                await productModel.deleteMany({ applicationId: savedApplication.renewedApplicationId });
                return;
            }
            if (savedApplication.renewedCertificateId) {
                const renewedCert = await certificateModel.findById(savedApplication.renewedCertificateId).select('applicationId branchId');
                if (renewedCert?.applicationId) {
                    await productModel.deleteMany({ applicationId: renewedCert.applicationId });
                    return;
                }
                if (renewedCert?.branchId) {
                    const nonAdOnAppIds = await applicationModel.find({
                        companyId: company.registrationNo,
                        branchId: renewedCert.branchId,
                        _id: { $ne: savedApplication._id },
                        type: { $ne: 'Ad-On' },
                        category: { $nin: ['Ad-On Application', 'Ad-On'] }
                    }).distinct('_id');
                    if (nonAdOnAppIds.length > 0) {
                        await productModel.deleteMany({ applicationId: { $in: nonAdOnAppIds } });
                    }
                    return;
                }
            }
            if (savedApplication.branchId) {
                const nonAdOnAppIds = await applicationModel.find({
                    companyId: company.registrationNo,
                    branchId: savedApplication.branchId,
                    _id: { $ne: savedApplication._id },
                    type: { $ne: 'Ad-On' },
                    category: { $nin: ['Ad-On Application', 'Ad-On'] }
                }).distinct('_id');
                if (nonAdOnAppIds.length > 0) {
                    await productModel.deleteMany({ applicationId: { $in: nonAdOnAppIds } });
                }
            }
        };

        // Create Product documents for each product listed
        if (productList && productList.length > 0) {
            try {
                if (category === 'Renewal Application') {
                    await cleanupRenewedProducts();
                }

                const productDocs = productList
                    .filter(name => name.trim())
                    .map(name => ({
                        name: name.trim(),
                        companyId: company.registrationNo,
                        applicationId: savedApplication._id,
                        branchId: savedApplication.branchId,
                        createdBy: company._id,
                        status: 'requested'
                    }));
                if (productDocs.length > 0) {
                    await productModel.insertMany(productDocs);
                }
            } catch (err) {
                console.error('Failed to create products for application', err);
            }
        } else if (category === 'Renewal Application') {
            try {
                await cleanupRenewedProducts();
            } catch (err) {
                console.error('Failed to delete old products on renewal', err);
            }
        }

        res.status(201).json(savedApplication);
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
};

// Update application
const updateApplication = async (req, res) => {
    try {
        const application = await applicationModel.findById(req.params.id);
        if (!application) {
            return res.status(404).json({ message: 'Application not found' });
        }

        const isAdmin = req.user.role === 'admin' || req.user.role === 'super admin';

        // Ownership check for non-admin callers
        if (!isAdmin && application.companyId !== req.user.registrationNo) {
            return res.status(403).json({ message: 'Access denied. You do not own this application.' });
        }

        // Strict admin edit gate: requires client approval before modifying submitted details
        if (isAdmin && application.editRequest?.status !== 'approved') {
            return res.status(403).json({
                message: 'Client approval is required before editing this application. Please submit an edit request first.'
            });
        }

        const updateData = { ...req.body };

        // Parse array fields cleanly whether JSON-encoded, array, or comma-separated
        const parseArrayField = (val) => {
            if (Array.isArray(val)) return val.map(v => String(v).trim()).filter(Boolean);
            if (typeof val === 'string') {
                const trimmed = val.trim();
                if (!trimmed) return [];
                if (trimmed.startsWith('[')) {
                    try {
                        const parsed = JSON.parse(trimmed);
                        if (Array.isArray(parsed)) return parsed.map(v => String(v).trim()).filter(Boolean);
                    } catch { /* fallback to comma split */ }
                }
                return trimmed.split(',').map(v => v.trim()).filter(Boolean);
            }
            return [];
        };

        if (updateData.foodSafetyPrograms !== undefined) {
            application.foodSafetyPrograms = parseArrayField(updateData.foodSafetyPrograms);
        }

        if (updateData.geographicMarkets !== undefined) {
            application.geographicMarkets = parseArrayField(updateData.geographicMarkets);
        }

        // Parse JSON fields safely if sent as strings (e.g., via multipart/form-data)
        const parsedJsonFields = {};
        ['manufacturingFacility', 'additionalFacilities', 'packagingPlant', 'authorizedBy', 'primaryContact'].forEach(field => {
            if (updateData[field] !== undefined) {
                if (typeof updateData[field] === 'string') {
                    const trimmed = updateData[field].trim();
                    if (!trimmed) return;
                    try {
                        parsedJsonFields[field] = JSON.parse(trimmed);
                    } catch {
                        throw new Error(`Invalid JSON format in field: ${field}`);
                    }
                } else {
                    parsedJsonFields[field] = updateData[field];
                }
            }
        });

        if (parsedJsonFields.primaryContact) {
            const pc = parsedJsonFields.primaryContact;
            if (!pc.name || !pc.email || !pc.positionTitle || !pc.telephoneNo) {
                return res.status(400).json({
                    message: 'All Primary Contact fields (Name, Email, Position/Title, and Phone Number) must be populated'
                });
            }
            application.primaryContact = pc;
        }

        if (parsedJsonFields.manufacturingFacility) {
            application.manufacturingFacility = parsedJsonFields.manufacturingFacility;
        }
        if (parsedJsonFields.additionalFacilities !== undefined) {
            application.additionalFacilities = Array.isArray(parsedJsonFields.additionalFacilities)
                ? parsedJsonFields.additionalFacilities
                : [];
        }
        if (parsedJsonFields.packagingPlant) {
            application.packagingPlant = parsedJsonFields.packagingPlant;
        }
        if (parsedJsonFields.authorizedBy) {
            const authBy = { ...parsedJsonFields.authorizedBy };
            if (!authBy.dateAuthorized) {
                delete authBy.dateAuthorized;
            }
            application.authorizedBy = {
                ...(application.authorizedBy?.toObject ? application.authorizedBy.toObject() : (application.authorizedBy || {})),
                ...authBy
            };
        }

        // Assign non-enum scalar fields safely
        const nonEnumScalars = [
            'description',
            'requestedDate',
            'previousHalalAgency',
            'supervisingHalalAgency',
            'otherFoodSafetyProgram',
            'marketTypeOther',
            'brandTypeOther',
            'geographicMarketsOther',
            'geopoliticalRegion',
            'nigerianState'
        ];
        nonEnumScalars.forEach(field => {
            if (updateData[field] !== undefined) {
                if (field === 'requestedDate' && !updateData[field]) return;
                application[field] = updateData[field];
            }
        });

        // Assign enum-restricted fields only when non-empty (avoid Mongoose enum validation errors on "")
        const enumScalars = [
            'hasAppliedBefore',
            'hasBeenSupervisedBefore',
            'marketType',
            'brandType',
            'usesPorkOrDerivatives',
            'usesAnimalMeatOrDerivatives',
            'usesGelatinOrCapsule',
            'containsAlcohol',
            'additivesOrFlavourContainAlcohol',
            'usesGlycerineOrDerivatives'
        ];
        enumScalars.forEach(field => {
            if (updateData[field] !== undefined && String(updateData[field]).trim() !== '') {
                application[field] = updateData[field];
            }
        });

        // Clear agency fields if answer is "no"
        if (application.hasAppliedBefore === 'no') {
            application.previousHalalAgency = '';
        }
        if (application.hasBeenSupervisedBefore === 'no') {
            application.supervisingHalalAgency = '';
        }

        // Optional document replacements uploaded via req.files
        if (req.files && Object.keys(req.files).length > 0) {
            const docFields = ['mancapDocument', 'nafdacDocument', 'cacDocument', 'companyProfileDocument', 'rawMaterialsDocument'];
            for (const field of docFields) {
                const fileArr = req.files[field];
                if (fileArr && fileArr[0]) {
                    const uploaded = await uploadFileToGridFS(req, fileArr[0], application._id, 1, 0, true);
                    application[field] = uploaded.path;
                }
            }
        }

        // Diff-sync productList with Product documents without losing existing product statuses/categories
        if (updateData.productList !== undefined) {
            const rawProducts = parseArrayField(updateData.productList);
            const seenLower = new Set();
            const normalizedProducts = [];
            for (const name of rawProducts) {
                const lower = name.toLowerCase();
                if (!seenLower.has(lower)) {
                    seenLower.add(lower);
                    normalizedProducts.push(name);
                }
            }
            application.productList = normalizedProducts;

            const existingProducts = await productModel.find({ applicationId: application._id });
            const existingByLower = new Map(existingProducts.map(p => [String(p.name || '').trim().toLowerCase(), p]));

            const toDeleteIds = existingProducts
                .filter(p => !seenLower.has(String(p.name || '').trim().toLowerCase()))
                .map(p => p._id);

            if (toDeleteIds.length > 0) {
                await productModel.deleteMany({ _id: { $in: toDeleteIds } });
            }

            const toInsert = normalizedProducts
                .filter(name => !existingByLower.has(name.toLowerCase()))
                .map(name => ({
                    name,
                    companyId: application.companyId,
                    applicationId: application._id,
                    branchId: application.branchId,
                    createdBy: application.company || req.user._id,
                    status: 'requested'
                }));

            if (toInsert.length > 0) {
                await productModel.insertMany(toInsert);
            }
        }

        // Consume admin edit approval once saved so application re-locks until another approval
        if (isAdmin) {
            const completedAt = new Date();
            const completedByName = req.user.fullName || req.user.email || 'Administrator';
            application.editRequest = {
                ...(application.editRequest?.toObject ? application.editRequest.toObject() : (application.editRequest || {})),
                status: 'completed',
                completedAt,
                completedBy: req.user._id,
                completedByName
            };
            if (Array.isArray(application.editRequest.history) && application.editRequest.history.length > 0) {
                const latestIdx = application.editRequest.history.length - 1;
                application.editRequest.history[latestIdx].status = 'completed';
                application.editRequest.history[latestIdx].completedAt = completedAt;
                application.editRequest.history[latestIdx].completedByName = completedByName;
            }
            application.markModified('editRequest');
        }

        await application.save();

        const populatedApplication = await applicationModel.findById(application._id)
            .populate('company', 'companyName registrationNo email phone companyContact contact address lga city state country')
            .populate('branchId');

        // Notify client when admin completes the approved edit
        if (isAdmin) {
            const companyOwner = await userModel.findOne({ registrationNo: application.companyId, isUnderCompany: false })
                || await userModel.findById(application.company)
                || await userModel.findOne({ registrationNo: application.companyId });

            if (companyOwner) {
                try {
                    await new notificationModel({
                        title: 'Application Updated',
                        message: `Your approved edits for application (${application.applicationNumber}) have been applied by ${req.user.fullName || req.user.email || 'an administrator'}.`,
                        forAdmin: false,
                        type: 'application',
                        companyId: companyOwner._id
                    }).save();

                    const recipients = await getCompanyRecipients(application.companyId, companyOwner);
                    if (recipients.length > 0) {
                        sendApplicationEditedByAdminEmail(
                            recipients,
                            companyOwner.companyName || companyOwner.fullName || 'Valued Client',
                            application.applicationNumber,
                            application._id,
                            req.user.fullName || req.user.email || 'An Administrator',
                            application.editRequest?.details || ''
                        ).catch(err => console.error('Failed to send application updated email:', err));
                    }
                } catch (notifyErr) {
                    console.error('Failed to notify client after admin edit:', notifyErr);
                }
            }
        }

        res.json(populatedApplication);
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
};

// Request client permission to edit a submitted application (Admin only)
const requestApplicationEdit = async (req, res) => {
    try {
        const { details } = req.body;
        if (typeof details !== 'string' || details.trim().length < 5) {
            return res.status(400).json({
                message: 'Please provide clear details of what you want to edit (at least 5 characters).'
            });
        }

        const application = await applicationModel.findById(req.params.id);
        if (!application) {
            return res.status(404).json({ message: 'Application not found' });
        }

        if (application.status === 'Rejected') {
            return res.status(400).json({ message: 'Cannot request an edit for a rejected application.' });
        }

        if (application.editRequest?.status === 'pending') {
            return res.status(400).json({
                message: 'An edit request is already pending client approval for this application.'
            });
        }

        if (application.editRequest?.status === 'approved') {
            return res.status(400).json({
                message: 'An edit request is already approved for this application. You can edit the application directly.'
            });
        }

        const requestedAt = new Date();
        const requestedByName = req.user.fullName || req.user.email || 'Administrator';
        const trimmedDetails = details.trim();
        const existingHistory = Array.isArray(application.editRequest?.history)
            ? application.editRequest.history.map(item => (item?.toObject ? item.toObject() : item))
            : [];

        existingHistory.push({
            status: 'pending',
            details: trimmedDetails,
            requestedBy: req.user._id,
            requestedByName,
            requestedAt
        });

        application.editRequest = {
            status: 'pending',
            details: trimmedDetails,
            requestedBy: req.user._id,
            requestedByName,
            requestedAt,
            respondedBy: undefined,
            respondedByName: '',
            respondedAt: undefined,
            rejectionReason: '',
            completedAt: undefined,
            completedBy: undefined,
            completedByName: '',
            history: existingHistory
        };
        application.markModified('editRequest');
        await application.save();

        const populatedApplication = await applicationModel.findById(application._id)
            .populate('company', 'companyName registrationNo email phone companyContact contact address lga city state country')
            .populate('branchId');

        const companyOwner = await userModel.findOne({ registrationNo: application.companyId, isUnderCompany: false })
            || await userModel.findById(application.company)
            || await userModel.findOne({ registrationNo: application.companyId });

        if (companyOwner) {
            try {
                await new notificationModel({
                    title: 'Edit Request for Application',
                    message: `An administrator has requested permission to edit your application (${application.applicationNumber}).\n\nRequested changes:\n${trimmedDetails}`,
                    forAdmin: false,
                    showAsModal: true,
                    type: 'application',
                    companyId: companyOwner._id,
                    actionType: 'respond_edit_request',
                    actionData: {
                        applicationId: application._id.toString(),
                        applicationNumber: application.applicationNumber
                    }
                }).save();

                const recipients = await getCompanyRecipients(application.companyId, companyOwner);
                if (recipients.length > 0) {
                    sendEditRequestEmail(
                        recipients,
                        companyOwner.companyName || companyOwner.fullName || 'Valued Client',
                        application.applicationNumber,
                        application._id,
                        requestedByName,
                        trimmedDetails,
                        populatedApplication?.branchId?.branchName || '',
                        requestedAt
                    ).catch(err => console.error('Failed to send edit request email to client:', err));
                }
            } catch (notifyErr) {
                console.error('Failed to send client edit request notification:', notifyErr);
            }
        }

        res.json({
            status: 'success',
            message: 'Edit request sent to client',
            application: populatedApplication
        });
    } catch (error) {
        console.error('Error requesting application edit:', error);
        res.status(500).json({ message: error.message });
    }
};

// Client accepts or rejects an admin edit request
const respondToEditRequest = async (req, res) => {
    try {
        const { decision, rejectionReason } = req.body;
        if (!['approved', 'rejected'].includes(decision)) {
            return res.status(400).json({ message: 'Invalid decision. Must be "approved" or "rejected".' });
        }

        const application = await applicationModel.findById(req.params.id);
        if (!application) {
            return res.status(404).json({ message: 'Application not found' });
        }

        if (application.companyId !== req.user.registrationNo) {
            return res.status(403).json({ message: 'Access denied. You do not own this application.' });
        }

        if (application.editRequest?.status !== 'pending') {
            return res.status(400).json({ message: 'No pending edit request found for this application.' });
        }

        const respondedAt = new Date();
        const respondedByName = req.user.fullName || req.user.companyName || req.user.email || 'Client';
        const cleanRejectionReason = decision === 'rejected' ? String(rejectionReason || '').trim() : '';

        application.editRequest.status = decision;
        application.editRequest.respondedBy = req.user._id;
        application.editRequest.respondedByName = respondedByName;
        application.editRequest.respondedAt = respondedAt;
        application.editRequest.rejectionReason = cleanRejectionReason;

        if (Array.isArray(application.editRequest.history) && application.editRequest.history.length > 0) {
            const latestIdx = application.editRequest.history.length - 1;
            if (application.editRequest.history[latestIdx].status === 'pending') {
                application.editRequest.history[latestIdx].status = decision;
                application.editRequest.history[latestIdx].respondedBy = req.user._id;
                application.editRequest.history[latestIdx].respondedByName = respondedByName;
                application.editRequest.history[latestIdx].respondedAt = respondedAt;
                application.editRequest.history[latestIdx].rejectionReason = cleanRejectionReason;
            }
        }
        application.markModified('editRequest');
        await application.save();

        const populatedApplication = await applicationModel.findById(application._id)
            .populate('company', 'companyName registrationNo email phone companyContact contact address lga city state country')
            .populate('branchId');

        const companyOwner = await userModel.findOne({ registrationNo: application.companyId, isUnderCompany: false })
            || await userModel.findById(application.company);
        const companyName = companyOwner?.companyName || companyOwner?.fullName || req.user.companyName || 'The client';

        try {
            await new notificationModel({
                title: decision === 'approved' ? 'Application Edit Request Approved' : 'Application Edit Request Rejected',
                message: decision === 'approved'
                    ? `${companyName} approved the edit request for application (${application.applicationNumber}). You may now edit the application.`
                    : `${companyName} rejected the edit request for application (${application.applicationNumber}).${cleanRejectionReason ? ` Reason: ${cleanRejectionReason}` : ''}`,
                forAdmin: true,
                type: 'application',
                companyId: companyOwner?._id || req.user._id
            }).save();

            const emailSet = new Set();
            if (application.editRequest?.requestedBy) {
                const requester = await userModel.findById(application.editRequest.requestedBy).select('email').lean();
                if (requester?.email) emailSet.add(requester.email);
            }
            const admins = await userModel.find({ role: { $in: ['admin', 'super admin'] } }).select('email').lean();
            admins.forEach(a => {
                if (a.email) emailSet.add(a.email);
            });
            const recipientEmails = Array.from(emailSet);
            if (recipientEmails.length > 0) {
                sendEditRequestResponseEmail(
                    recipientEmails,
                    companyName,
                    application.applicationNumber,
                    application._id,
                    decision,
                    cleanRejectionReason
                ).catch(err => console.error('Failed to send edit request response email:', err));
            }
        } catch (notifyErr) {
            console.error('Failed to notify admins of edit request response:', notifyErr);
        }

        res.json({
            status: 'success',
            message: decision === 'approved'
                ? 'Edit request approved. The administrator can now update your application.'
                : 'Edit request rejected.',
            application: populatedApplication
        });
    } catch (error) {
        console.error('Error responding to edit request:', error);
        res.status(500).json({ message: error.message });
    }
};

// Delete application
const deleteApplication = async (req, res) => {
    try {
        const application = await applicationModel.findById(req.params.id);
        if (!application) {
            return res.status(404).json({ message: 'Application not found' });
        }

        // Ownership check
        if (req.user.role !== "admin" && req.user.role !== "super admin" && application.companyId !== req.user.registrationNo) {
            return res.status(403).json({ message: 'Access denied. You do not own this application.' });
        }

        await applicationModel.findByIdAndDelete(req.params.id);
        res.json({ message: 'Application deleted successfully' });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Get applications for renewal (eligible completed/active/expired Initial & Ad-On applications)
const getRenewalApplications = async (req, res) => {
    const company = req.user

    try {
        let build = {
            status: { $in: ['Accepted', 'Certified', 'Issued', 'Active', 'Expiring Soon', 'Expired'] }
        };

        // If not admin, only show their own applications
        if (req.user.role !== "admin" && company.registrationNo && req.user.role !== "super admin") {
            build.companyId = company.registrationNo;
        }

        const applications = await applicationModel.find(build)
            .select('applicationNumber category type status branchId product productList description createdAt hasAppliedBefore previousHalalAgency hasBeenSupervisedBefore supervisingHalalAgency foodSafetyPrograms')
            .sort({ createdAt: -1 })
            .populate('company', 'companyName registrationNo email phone address')
            .populate('branchId');

        res.json(applications);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Search applications
const searchApplications = async (req, res) => {
    const { applicationNumber, date, status, category } = req.query;
    const company = req.user;

    try {
        let build = {};

        // Application number search
        if (applicationNumber) {
            build.applicationNumber = { $regex: applicationNumber, $options: 'i' };
        }

        // Date search (assuming date is in YYYY-MM-DD format)
        if (date) {
            const startDate = new Date(date);
            const endDate = new Date(date);
            endDate.setDate(endDate.getDate() + 1);

            build.createdAt = {
                $gte: startDate,
                $lt: endDate
            };
        }

        // Status filter
        if (status) {
            build.status = status;
        }

        // Category filter
        if (category) {
            build.category = category;
        }

        // If not admin, only show their own applications
        if (req.user.role !== "admin" && company.registrationNo && req.user.role !== "super admin") {
            build.companyId = company.registrationNo;
        }

        const applications = await applicationModel.find(build)
            .sort({ createdAt: -1 });

        res.json(applications);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

const rejectApplication = async (req, res) => {
    const { id } = req.params
    const { reason } = req.body
    try {
        const application = await applicationModel.findById(id)
        if (!application) {
            return res.status(404).json({
                status: "error",
                message: "No application with this id found"
            })
        }

        application.reason = reason
        application.status = "Rejected"

        await application.save()

        // Delete all products associated with this rejected application instantly
        try {
            await productModel.deleteMany({ applicationId: application._id });
            console.log(`🗑️ Deleted products for rejected application: ${application._id}`);
        } catch (err) {
            console.error('Failed to delete products for rejected application:', err);
        }

        const company = await userModel.findOne({ registrationNo: application.companyId });
        if (company) {
            try {
                const title = 'Application Rejected';
                const message = `Your application (${application.applicationNumber}) has been rejected. Next Step: Please review the rejection reason and contact support if you need further clarification.`;
                const notification = new notificationModel({
                    title,
                    message,
                    forAdmin: false,
                    type: 'application',
                    companyId: company._id
                });
                await notification.save();

                // Send email notification to all company members
                getCompanyRecipients(application.companyId, company).then(recipients => {
                    if (recipients.length > 0) {
                        sendTrackingUpdateEmail(
                            recipients,
                            company.companyName || company.fullName || 'Valued Client',
                            application.applicationNumber,
                            title,
                            message
                        ).catch(err => console.error('Failed to send tracking email:', err));
                    }
                }).catch(err => console.error('Failed to resolve recipients:', err));
            } catch (err) {
                console.error(err);
            }
        }

        res.status(200).json({
            status: "success",
            message: "Application rejected successfully"
        })
    } catch (error) {
        console.log(error);
        res.status(500).json({ message: error.message });
    }
}

const acceptApplication = async (req, res) => {
    const { id } = req.params
    const { reason } = req.body
    try {
        const application = await applicationModel.findById(id)
        if (!application) {
            return res.status(404).json({
                status: "error",
                message: "No application with this id found"
            })
        }

        if (reason) application.reason = reason
        application.status = "Accepted"
        // Advance to step 2 (Application Accepted) if still at step 1
        if (application.processStep < 2) {
            application.processStep = 2;
            if (!application.processData) application.processData = {};
            application.processData.acceptedAt = new Date();
        }

        await application.save()

        const company = await userModel.findOne({ registrationNo: application.companyId });
        if (company) {
            try {
                const title = 'Application Accepted';
                const message = `Your application (${application.applicationNumber}) has been accepted!`;
                const notification = new notificationModel({
                    title,
                    message,
                    forAdmin: false,
                    type: 'application',
                    companyId: company._id
                });
                await notification.save();

                // Send email notification to all company members
                getCompanyRecipients(application.companyId, company).then(recipients => {
                    if (recipients.length > 0) {
                        applicationAcceptedEmail(
                            recipients,
                            company.companyName || company.fullName || 'Valued Client',
                            application.applicationNumber
                        ).catch(err => console.error('Failed to send application accepted email:', err));
                    }
                }).catch(err => console.error('Failed to resolve recipients:', err));
            } catch (err) {
                console.error(err);
            }
        }

        res.status(200).json({
            status: "success",
            message: "Application accepted successfully"
        })
    } catch (error) {
        console.log(error);
        res.status(500).json({ message: error.message });
    }
}

const renewApplication = async (req, res) => {
    const { id } = req.params;
    const idempotencyKey = extractIdempotencyKey(req);

    try {
        const lockResult = await withSubmissionLock(`renew-endpoint:${id}`, async () => {
            if (idempotencyKey) {
                const existingByKey = await applicationModel.findOne({ idempotencyKey });
                if (existingByKey) {
                    return { deduplicated: true, application: existingByKey };
                }
            }

            const sourceApplication = await applicationModel.findById(id);

            if (!sourceApplication) {
                return {
                    errorStatus: 404,
                    errorPayload: {
                        status: "error",
                        message: "No application with this id found"
                    }
                };
            }

            // Check if an active renewal application for this specific source application already exists
            const existingRenewal = await applicationModel.findOne({
                companyId: sourceApplication.companyId,
                renewedApplicationId: sourceApplication._id,
                category: "Renewal Application",
                status: { $nin: ["Issued", "Rejected", "Expired", "Active", "Expiring Soon", "Certified", "Cancelled"] }
            });

            if (existingRenewal) {
                return {
                    errorStatus: 400,
                    errorPayload: {
                        status: "error",
                        message: `An active renewal application for '${sourceApplication.applicationNumber || sourceApplication.category}' already exists. Please complete or cancel the existing one before starting a new renewal.`
                    }
                };
            }

            const sourceCert = await certificateModel.findOne({
                applicationId: sourceApplication._id,
                status: { $ne: 'Inactive' }
            }).sort({ createdAt: -1 });

            const isAdOnSource = sourceApplication.type === 'Ad-On' ||
                sourceApplication.category?.toLowerCase().includes('ad-on') ||
                sourceCert?.certificateType?.toLowerCase().includes('ad-on');

            // Clone the application data
            const applicationObj = sourceApplication.toObject();

            // Remove identifier fields
            delete applicationObj._id;
            delete applicationObj.idempotencyKey;
            delete applicationObj.createdAt;
            delete applicationObj.updatedAt;
            delete applicationObj.__v;

            // Generate new application number
            const timestamp = Date.now().toString().slice(-8);
            const prefix = sourceApplication.applicationNumber?.split('-')[0] || "REN";
            const newApplicationNumber = `${prefix}-REN-${timestamp}`;

            // Set renewal specific fields
            const renewalApplicationData = {
                ...applicationObj,
                applicationNumber: newApplicationNumber,
                category: "Renewal Application",
                status: "Submitted",
                type: "Renewal",
                renewedApplicationId: sourceApplication._id,
                renewedCertificateId: sourceCert?._id || undefined,
                description: isAdOnSource
                    ? (applicationObj.description?.toLowerCase().includes('ad-on')
                        ? applicationObj.description
                        : `Ad-On Renewal for ${sourceApplication.applicationNumber}`)
                    : applicationObj.description,
                requestedDate: new Date(),
                processStep: 1,
                processData: {}
            };
            if (idempotencyKey) {
                renewalApplicationData.idempotencyKey = idempotencyKey;
            }

            let newApplication;
            try {
                newApplication = new applicationModel(renewalApplicationData);
                await newApplication.save();
            } catch (saveErr) {
                if (saveErr.code === 11000 && idempotencyKey && saveErr.keyPattern?.idempotencyKey) {
                    const existingByKey = await applicationModel.findOne({ idempotencyKey });
                    if (existingByKey) {
                        return { deduplicated: true, application: existingByKey };
                    }
                }
                throw saveErr;
            }

            if (sourceCert) {
                await certificateModel.findByIdAndUpdate(sourceCert._id, { status: 'Renewal' });
            }

            return { deduplicated: false, application: newApplication };
        });

        if (lockResult.errorStatus) {
            return res.status(lockResult.errorStatus).json(lockResult.errorPayload);
        }

        if (lockResult.deduplicated) {
            return res.status(200).json({
                status: "success",
                message: "Renewal application already submitted",
                application: lockResult.application
            });
        }

        res.status(201).json({
            status: "success",
            message: "New renewal application created successfully",
            application: lockResult.application
        });
    } catch (error) {
        console.error("Renewal Error:", error);
        res.status(500).json({ message: error.message });
    }
};

// Update application process step
const updateProcessStep = [processUpload.fields([{ name: 'file', maxCount: 10 }, { name: 'label', maxCount: 10 }, { name: 'prepDoc', maxCount: 3 }, { name: 'ncRejectFile', maxCount: 20 }]), async (req, res) => {
    const { id } = req.params;
    const { step, subStep, data } = req.body;
    const stepNum = parseInt(step);

    try {
        const application = await applicationModel.findById(id);
        if (!application) return res.status(404).json({ message: 'Application not found' });

        if (!application.processData) application.processData = {};
        if (!application.processData.audit) application.processData.audit = {};

        let filePath = null;

        const sendNotification = async (title, message, showAsModal = false, actionType = null, actionData = null) => {
            try {
                const company = await userModel.findOne({ registrationNo: application.companyId });
                if (company) {
                    const notification = new notificationModel({
                        title,
                        message,
                        forAdmin: false,
                        type: 'application',
                        companyId: company._id,
                        showAsModal,
                        actionType: actionType || undefined,
                        actionData: actionData || undefined
                    });
                    await notification.save();
                }
            } catch (err) {
                console.error('Failed to create notification', err);
            }
        };

        const filePaths = [];
        const fileIds = [];
        if (req.files && req.files['file'] && req.files['file'].length > 0) {
            for (const fileObj of req.files['file']) {
                const uploaded = await uploadFileToGridFS(req, fileObj, id, stepNum, subStep, true);
                filePaths.push(uploaded.path);
                fileIds.push(uploaded.id);
            }
        }
        filePath = filePaths[0]; // For backward compatibility in some cases

        const labelPaths = [];
        const labelIds = [];
        if (req.files && req.files['label'] && req.files['label'].length > 0) {
            for (const fileObj of req.files['label']) {
                const uploaded = await uploadFileToGridFS(req, fileObj, id, stepNum, subStep, true);
                labelPaths.push(uploaded.path);
                labelIds.push(uploaded.id);
            }
        }

        const prepDocPaths = [];
        const prepDocIds = [];
        if (req.files && req.files['prepDoc'] && req.files['prepDoc'].length > 0) {
            for (const fileObj of req.files['prepDoc']) {
                const uploaded = await uploadFileToGridFS(req, fileObj, id, stepNum, subStep, true);
                prepDocPaths.push({ name: fileObj.originalname, url: uploaded.path });
                prepDocIds.push(uploaded.id);
            }
        }

        switch (stepNum) {
            case 2:
                // Accept Application
                application.status = 'Accepted';
                application.processData.acceptedAt = new Date();
                application.processStep = Math.max(application.processStep, 4);
                await sendNotification('Application Accepted', `Your application (${application.applicationNumber}) has been formally accepted. Next Step: Please await the issuance of your invoice, which will be sent to you shortly.`);

                const companyAccepted = await userModel.findOne({ registrationNo: application.companyId });
                if (companyAccepted) {
                    const recipients = await getCompanyRecipients(application.companyId, companyAccepted);
                    if (recipients.length > 0) {
                        applicationAcceptedEmail(
                            recipients,
                            companyAccepted.companyName || companyAccepted.fullName || 'Valued Client',
                            application.applicationNumber
                        ).catch(err => console.error('Failed to send Application Accepted email to client:', err));
                    }
                }
                break;
            case 3:
                // Product Approval Forms Received
                application.status = 'Product Forms Received';
                application.processData.productFormsReceivedAt = new Date();
                application.processStep = Math.max(application.processStep, 4);
                await sendNotification('Forms Received', `Product approval forms for application (${application.applicationNumber}) have been received. Next Step: Please await your invoice.`);

                const companyForms = await userModel.findOne({ registrationNo: application.companyId });
                if (companyForms) {
                    const recipients = await getCompanyRecipients(application.companyId, companyForms);
                    if (recipients.length > 0) {
                        sendTrackingUpdateEmail(
                            recipients,
                            companyForms.companyName || companyForms.fullName || 'Valued Client',
                            application.applicationNumber,
                            'Product Approval Forms Received',
                            'Your product approval forms have been successfully received by our team. Please await your invoice which will be issued shortly.'
                        ).catch(err => console.error('Failed to send Product Forms email to client:', err));
                    }
                }
                break;
            case 4: {
                // Invoice Sent - upload or reupload invoice file
                const isReupload = Boolean(application.processData?.invoiceFile || application.processData?.invoiceSentAt);

                // Update application status if payment hasn't already been confirmed
                if (!application.processData?.paymentConfirmedAt && (application.processStep <= 5 || application.status === 'Accepted' || application.status === 'Product Forms Received')) {
                    application.status = 'Invoice Sent';
                }

                if (filePath) {
                    application.processData.invoiceFile = filePath;
                    if (fileIds && fileIds[0]) {
                        application.processData.invoiceFileId = fileIds[0];
                    }

                    // Automatically create/update Invoice document
                    const company = await userModel.findOne({ registrationNo: application.companyId });
                    if (company) {
                        let invoice = await invoiceModel.findOne({ applicationId: id });
                        if (!invoice) {
                            const timestamp = Date.now().toString().slice(-6);
                            invoice = new invoiceModel({
                                invoiceNumber: `INV-${timestamp}`,
                                applicationId: id,
                                userId: company._id,
                                amount: 0,
                                status: 'Issued',
                                description: `Application ${application.applicationNumber} - Halal Certification`,
                                issuedAt: new Date(),
                                invoiceFile: filePath
                            });
                        } else {
                            invoice.invoiceFile = filePath;
                            // Reset invoice status and clear rejections/proof if payment hasn't already been approved
                            if (invoice.status !== 'Paid' && invoice.status !== 'Proof of Payment Approved' && !application.processData?.paymentConfirmedAt) {
                                invoice.status = 'Issued';
                                invoice.rejectionReason = null;
                                invoice.rejectedAt = null;
                                invoice.proofRejectionReason = null;
                                invoice.proofRejectedAt = null;
                                invoice.proofOfPayment = null;
                            }
                            invoice.issuedAt = new Date();
                            invoice.reminderSentAt = null;
                            invoice.reminderCount = 0;
                        }
                        await invoice.save();
                    }
                }

                if (!application.processData.invoiceSentAt) {
                    application.processData.invoiceSentAt = new Date();
                }
                application.processData.invoiceUpdatedAt = new Date();
                application.processStep = Math.max(application.processStep, 5);

                const notifTitle = isReupload ? 'Invoice Updated' : 'Invoice Sent';
                const notifMessage = isReupload
                    ? `An updated invoice has been uploaded for your application (${application.applicationNumber}). Next Step: Please log into the portal to review the updated invoice and upload your proof of payment.`
                    : `An invoice has been sent for your application (${application.applicationNumber}). Next Step: Please log into the portal to view the invoice and upload your proof of payment.`;

                await sendNotification(notifTitle, notifMessage, true, 'view_invoice', { applicationId: id });

                const companyInvoice = await userModel.findOne({ registrationNo: application.companyId });
                if (companyInvoice) {
                    const invoiceDoc = await invoiceModel.findOne({ applicationId: id });
                    const recipients = await getCompanyRecipients(application.companyId, companyInvoice);
                    if (recipients.length > 0) {
                        invoiceIssuedEmail(
                            recipients,
                            companyInvoice.companyName || companyInvoice.fullName || 'Valued Client',
                            application.applicationNumber,
                            invoiceDoc?.invoiceNumber || application.applicationNumber,
                            invoiceDoc?.amount ? `₦${invoiceDoc.amount.toLocaleString()}` : 'See attached invoice'
                        ).catch(err => console.error(`Failed to send ${isReupload ? 'Invoice Updated' : 'Invoice Issued'} email to client:`, err));
                    }
                }
                break;
            }
            case 5: {
                // Payment Received — also mark invoice as Proof of Payment Approved
                application.status = 'Payment Received';
                application.processData.paymentConfirmedAt = new Date();
                application.processStep = Math.max(application.processStep, 6);

                // Update linked invoice status and preserve proofOfPayment on application processData
                const updatedInvoice = await invoiceModel.findOneAndUpdate(
                    { applicationId: id },
                    { status: 'Proof of Payment Approved', paidAt: new Date() },
                    { new: true }
                );
                if (updatedInvoice?.proofOfPayment) {
                    application.processData.proofOfPayment = updatedInvoice.proofOfPayment;
                }
                await sendNotification('Payment Received', `Your payment for application (${application.applicationNumber}) has been confirmed. Next Step: We will be proposing audit dates soon. Please check your dashboard to review and approve them.`);

                const companyPayment = await userModel.findOne({ registrationNo: application.companyId });
                if (companyPayment) {
                    const recipients = await getCompanyRecipients(application.companyId, companyPayment);
                    if (recipients.length > 0) {
                        paymentReceivedEmail(
                            recipients,
                            companyPayment.companyName || companyPayment.fullName || 'Valued Client',
                            application.applicationNumber
                        ).catch(err => console.error('Failed to send Payment Received email to client:', err));
                    }
                }
                break;
            }
            case 6: {
                // Audit sub-steps — all changes sync to the real audit collection
                application.status = 'Audit Session';
                const subStepNum = parseInt(subStep) || 1;

                if (subStepNum === 1 && data) {
                    // Sub-step 1: Conclude Date & Schedule Audit
                    let auditInfo;
                    try { auditInfo = JSON.parse(data); } catch { auditInfo = {}; }

                    const company = await userModel.findOne({ registrationNo: application.companyId, isUnderCompany: false })
                        || await userModel.findById(application.company)
                        || await userModel.findOne({ registrationNo: application.companyId });
                    if (!company) throw new Error('Company not found for this application');

                    let audit = await auditModel.findOne({ applicationId: id, status: { $ne: 'Completed' } });
                    if (!audit && application.processData?.audit?.auditId) {
                        audit = await auditModel.findById(application.processData.audit.auditId);
                    }

                    if (auditInfo.action === 'propose') {
                        // Phase 1: Propose 2 audit periods (date + fromTime + toDate)
                        const pDates = auditInfo.proposedDates || [];
                        if (pDates.length !== 2) {
                            throw new Error('Please propose exactly 2 date options');
                        }
                        for (let i = 0; i < pDates.length; i++) {
                            const pd = pDates[i];
                            if (!pd.date) throw new Error(`Date is required for option ${i + 1}`);
                            if (!pd.fromTime) throw new Error(`Time is required for option ${i + 1}`);
                            pd.toDate = pd.toDate || pd.date;
                            pDates[i].time = pd.fromTime; // backward compat
                        }

                        if (!audit) {
                            audit = new auditModel({
                                applicationId: id,
                                userId: company._id,
                                branchId: application.branchId,
                                proposedDates: pDates,
                                status: 'Proposed'
                            });
                        } else {
                            audit.proposedDates = pDates;
                            audit.status = 'Proposed';
                            audit.rejectReason = undefined;
                            audit.scheduledDate = undefined;
                            audit.scheduledTime = undefined;
                        }
                        await audit.save();

                        // Mirror to processData
                        application.processData.audit.proposedDates = pDates;
                        application.processData.audit.status = 'Proposed';
                        application.processData.audit.auditId = audit._id.toString();
                        application.processData.audit.auditRejected = false;
                        application.processData.audit.rejectReason = undefined;
                        application.processData.audit.subStep = Math.max(application.processData.audit.subStep || 0, 1);

                        await sendNotification('Audit Dates Proposed', `2 audit date options have been proposed for your application (${application.applicationNumber}). Next Step: Please log in to select your preferred date or propose alternative dates.\n\nNOTE: Adequate transportation and accommodation (for audit exceeding one day), and other logistics will be borne and provided by the auditee during an audit exercise.`, true, 'respond_audit_schedule', { auditId: audit._id.toString() });

                        getCompanyRecipients(application.companyId, company).then(recipients => {
                            if (recipients.length > 0) {
                                auditDatesProposedEmail(
                                    recipients,
                                    company.companyName || company.fullName || 'Valued Client',
                                    application.applicationNumber
                                ).catch(err => console.error('Failed to send audit dates proposed email:', err));
                            }
                        }).catch(err => console.error('Failed to resolve recipients:', err));

                    } else if (auditInfo.action === 'finalizeDate') {
                        // Phase 2: Admin finalizes one of the options (counter-proposals or choice)
                        if (!audit) throw new Error('No audit record found');
                        if (!auditInfo.date || !auditInfo.time) throw new Error('Date and time are required to finalize');

                        audit.scheduledDate = new Date(auditInfo.date);
                        audit.scheduledTime = auditInfo.time;
                        if (auditInfo.toDate) audit.scheduledToDate = new Date(auditInfo.toDate);
                        audit.status = 'Date Concluded';
                        await audit.save();

                        application.processData.audit.scheduledDate = new Date(auditInfo.date);
                        application.processData.audit.scheduledTime = auditInfo.time;
                        if (auditInfo.toDate) application.processData.audit.scheduledToDate = new Date(auditInfo.toDate);
                        application.processData.audit.status = 'Date Concluded';
                        application.processData.audit.subStep = Math.max(application.processData.audit.subStep || 0, 1);

                        await sendNotification('Audit Date Concluded', `Audit date has been finalized as ${new Date(auditInfo.date).toLocaleDateString()} at ${auditInfo.time}. Next Step: Prepare your facility for the upcoming audit session.`, true, 'view_audit', { auditId: audit._id.toString() });

                    } else if (auditInfo.action === 'refix') {
                        // Admin with "Refix Audit Date" privilege or Super Admin refixes the date
                        const canRefix = req.user.role === 'super admin' || (req.user.privileges && req.user.privileges.some(p => p.toLowerCase() === 'refix audit date'));
                        if (!canRefix) {
                            return res.status(403).json({ message: 'Unauthorized. You do not have the "Refix Audit Date" privilege.' });
                        }

                        const isAlreadyAudited = Boolean(
                            application.processData?.audit?.auditedAt ||
                            (application.processData?.audit?.subStep || 0) >= 3 ||
                            application.processData?.audit?.status === 'Audited'
                        );
                        if (isAlreadyAudited) {
                            return res.status(400).json({ message: 'The audit session has already been marked as audited. The audit date cannot be refixed.' });
                        }

                        if (!audit) throw new Error('No audit record found for this application');
                        if (!auditInfo.date || !auditInfo.time) throw new Error('Date and time are required to refix audit date');

                        const newDate = new Date(auditInfo.date);
                        const newToDate = auditInfo.toDate ? new Date(auditInfo.toDate) : newDate;

                        audit.scheduledDate = newDate;
                        audit.scheduledTime = auditInfo.time;
                        audit.scheduledToDate = newToDate;
                        if (audit.auditors && audit.auditors.length > 0) {
                            audit.status = 'Scheduled';
                        } else {
                            audit.status = 'Date Concluded';
                        }
                        await audit.save();

                        application.processData.audit.scheduledDate = newDate;
                        application.processData.audit.scheduledTime = auditInfo.time;
                        application.processData.audit.scheduledToDate = newToDate;
                        application.processData.audit.status = audit.status;
                        application.processData.audit.refixedAt = new Date();
                        application.processData.audit.refixedBy = req.user.fullName || req.user.name || 'Admin';

                        const formattedDate = newDate.toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
                        const dateRangeDisplay = auditInfo.toDate && auditInfo.toDate !== auditInfo.date
                            ? `${formattedDate} to ${newToDate.toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })}`
                            : formattedDate;

                        await sendNotification(
                            'Audit Date Refixed',
                            `The audit date for application (${application.applicationNumber}) has been refixed to ${dateRangeDisplay} at ${auditInfo.time}. Next Step: Prepare your facility for the updated audit session.`,
                            true,
                            'view_audit',
                            { auditId: audit._id.toString() }
                        );

                        getCompanyRecipients(application.companyId, company).then(recipients => {
                            if (recipients.length > 0) {
                                sendTrackingUpdateEmail(
                                    recipients,
                                    company.companyName || company.fullName || 'Valued Client',
                                    application.applicationNumber,
                                    'Audit Date Rescheduled',
                                    `Your certification audit date has been refixed to ${dateRangeDisplay} at ${auditInfo.time}. Please ensure your facility is prepared for the audit session accordingly.`
                                ).catch(err => console.error('Failed to send audit date refixed email to client:', err));
                            }
                        }).catch(err => console.error('Failed to resolve recipients:', err));

                        if (audit.auditors && audit.auditors.length > 0) {
                            for (const auditor of audit.auditors) {
                                if (auditor.email) {
                                    sendAuditScheduledEmail(
                                        auditor.email,
                                        auditor.name || 'Auditor',
                                        auditor.role || 'Auditor',
                                        company.companyName || company.fullName || 'The company',
                                        application.applicationNumber,
                                        dateRangeDisplay,
                                        auditInfo.time
                                    ).catch(err => console.error(`Failed to send refixed audit email to auditor ${auditor.email}:`, err));
                                }
                            }
                        }

                    } else {
                        throw new Error('Invalid schedule action. Use "propose", "finalizeDate", or "refix".');
                    }

                } else if (subStepNum === 2) {
                    // Sub-step 2: Assign Auditors to concluded date
                    const isAlreadyAudited = Boolean(
                        application.processData?.audit?.auditedAt ||
                        (application.processData?.audit?.subStep || 0) >= 3 ||
                        application.processData?.audit?.status === 'Audited'
                    );
                    if (isAlreadyAudited) {
                        return res.status(400).json({ message: 'The audit session has already been marked as audited. Assigned auditors cannot be changed.' });
                    }

                    let auditInfo;
                    try { auditInfo = JSON.parse(data); } catch { auditInfo = {}; }

                    const auditorsList = auditInfo.auditors || [];
                    if (auditorsList.length === 0) {
                        throw new Error('At least one auditor must be assigned');
                    }
                    const hasLeadAuditor = auditorsList.some(aud => aud.role === 'Lead Auditor');
                    if (!hasLeadAuditor) {
                        throw new Error('At least one Lead Auditor must be assigned');
                    }
                    const leadAuditor = auditorsList.find(aud => aud.role === 'Lead Auditor') || auditorsList[0];

                    let audit2 = await auditModel.findOne({ applicationId: id, status: { $ne: 'Completed' } });
                    if (!audit2 && application.processData?.audit?.auditId) {
                        audit2 = await auditModel.findById(application.processData.audit.auditId);
                    }
                    if (!audit2) throw new Error('No audit record found. Please schedule dates first.');

                    audit2.staffName = leadAuditor.name || 'TBD';
                    audit2.auditorEmail = leadAuditor.email || '';
                    audit2.auditorPhone = leadAuditor.phone || '';
                    audit2.auditors = auditorsList;
                    audit2.status = 'Scheduled';
                    if (prepDocPaths.length > 0) {
                        audit2.prepDocuments = prepDocPaths;
                    }
                    await audit2.save();

                    application.processData.audit.auditors = auditorsList;
                    application.processData.audit.leadAuditorName = leadAuditor.name || '';
                    application.processData.audit.leadAuditorEmail = leadAuditor.email || '';
                    application.processData.audit.leadAuditorPhone = leadAuditor.phone || '';
                    application.processData.audit.status = 'Scheduled';
                    application.processData.audit.subStep = Math.max(application.processData.audit.subStep || 0, 2);

                    if (prepDocPaths.length > 0) {
                        application.processData.audit.prepDocuments = prepDocPaths;
                    }

                    // Fetch company for notification emails
                    const company2 = await userModel.findOne({ registrationNo: application.companyId });
                    const formattedDate2 = audit2.scheduledDate
                        ? new Date(audit2.scheduledDate).toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })
                        : 'TBD';
                    for (const auditor of auditorsList) {
                        if (auditor.email) {
                            sendAuditScheduledEmail(
                                auditor.email,
                                auditor.name || 'Auditor',
                                auditor.role || 'Auditor',
                                company2?.companyName || company2?.fullName || 'The company',
                                application.applicationNumber,
                                formattedDate2,
                                audit2.scheduledTime || ''
                            ).catch(err => console.error(`Failed to send audit email to ${auditor.email}:`, err));
                        }
                    }
                    await sendNotification('Auditors Assigned', `Auditors have been assigned for your audit session (${application.applicationNumber}). We have also attached preparation documents. Next Step: You will be contacted by the auditors shortly. Please log in to view and download the preparation documents to get your facility ready.\n\nNOTE: Adequate transportation and accommodation (for audit exceeding one day), and other logistics will be borne and provided by the auditee during an audit exercise.`, true, 'view_audit', { auditId: audit2._id.toString() });

                    if (company2) {
                        const recipients2 = await getCompanyRecipients(application.companyId, company2);
                        if (recipients2.length > 0) {
                            auditorsAssignedEmail(
                                recipients2,
                                company2.companyName || company2.fullName || 'Valued Client',
                                application.applicationNumber
                            ).catch(err => console.error('Failed to send auditors assigned email to client:', err));
                        }
                    }

                } else if (subStepNum === 3) {
                    // Sub-step 3: Audited — mark audit as Accepted/Completed
                    if (application.processData?.audit?.auditedAt) {
                        return res.json({ status: 'success', message: 'Application has already been marked as audited.', application });
                    }
                    const auditId = application.processData?.audit?.auditId;
                    if (auditId) {
                        const existingAudit = await auditModel.findById(auditId);
                        if (existingAudit && !['NC Flagged', 'Correction Needed', 'Completed'].includes(existingAudit.status)) {
                            existingAudit.status = 'Audited';
                            await existingAudit.save();
                        }
                    }
                    application.processData.audit.auditedAt = new Date();
                    application.processData.audit.subStep = Math.max(application.processData.audit.subStep || 0, 3);
                    application.processStep = Math.max(application.processStep, 6);
                    await sendNotification('Audited', `Your audit session for application (${application.applicationNumber}) has been marked as concluded. Next Step: Please wait for Non-Conformity (NC) review or Shari'a Logsheet initiation.`, true, 'view_audit', { auditId: application.processData?.audit?.auditId });

                    const company3 = await userModel.findOne({ registrationNo: application.companyId });
                    if (company3) {
                        const recipients3 = await getCompanyRecipients(application.companyId, company3);
                        if (recipients3.length > 0) {
                            auditCompletedEmail(
                                recipients3,
                                company3.companyName || company3.fullName || 'Valued Client',
                                application.applicationNumber
                            ).catch(err => console.error('Failed to send audit completed email to client:', err));
                        }
                    }

                } else if (subStepNum === 4) {
                    // Sub-step 4: NC Report upload — save file to audit record (create audit record if sub-step 1 was skipped, e.g. Ad-On applications)
                    if (filePath) {
                        const company4 = await userModel.findOne({ registrationNo: application.companyId, isUnderCompany: false })
                            || await userModel.findById(application.company)
                            || await userModel.findOne({ registrationNo: application.companyId });

                        let auditId = application.processData?.audit?.auditId;
                        let auditDoc = auditId ? await auditModel.findById(auditId) : null;
                        if (!auditDoc) {
                            auditDoc = await auditModel.findOne({ applicationId: id, status: { $ne: 'Completed' } });
                        }

                        if (auditDoc) {
                            auditDoc.ncReport = filePath;
                            auditDoc.status = 'NC Flagged';
                            await auditDoc.save();
                            auditId = auditDoc._id.toString();
                        } else if (company4) {
                            auditDoc = new auditModel({
                                applicationId: id,
                                userId: company4._id,
                                branchId: application.branchId,
                                ncReport: filePath,
                                status: 'NC Flagged'
                            });
                            await auditDoc.save();
                            auditId = auditDoc._id.toString();
                        }

                        if (!application.processData.audit) {
                            application.processData.audit = {};
                        }
                        if (auditId) {
                            application.processData.audit.auditId = auditId;
                        }
                        application.processData.audit.status = 'NC Flagged';
                        application.processData.audit.ncReport = filePath;
                        application.processData.audit.ncReportFile = filePath;
                        await sendNotification('NC Report Uploaded', `A Non-Conformity report has been uploaded for your application (${application.applicationNumber}). Next Step: Please log in to download the report and take the necessary corrective actions immediately.`, true, 'upload_nc_correction', { auditId: auditId });

                        if (company4) {
                            const ncReportUrl = buildFileUrl(filePath, req);
                            const recipients4 = await getCompanyRecipients(application.companyId, company4);
                            if (recipients4.length > 0) {
                                ncFlaggedEmail(
                                    recipients4,
                                    company4.companyName || company4.fullName || 'Valued Client',
                                    application.applicationNumber,
                                    ncReportUrl
                                ).catch(err => console.error('Failed to send NC Flagged email to client:', err));
                            }
                        }
                    }
                    application.processData.audit.subStep = Math.max(application.processData.audit.subStep || 0, 4);
                    application.processStep = Math.max(application.processStep, 6);

                } else if (subStepNum === 5) {
                    // Sub-step 5: NC Report Closed — resolve all corrections or reject them
                    let stepData;
                    try { stepData = JSON.parse(data); } catch { stepData = {}; }

                    const auditId = application.processData?.audit?.auditId;

                    if (stepData.action === 'rejectNc') {
                        // Upload any attached rejection documents to GridFS
                        const rejectFileUrls = [];
                        const rejectionFiles = (req.files && req.files['ncRejectFile']) || [];
                        for (const fileObj of rejectionFiles) {
                            const bucket = getGridFSBucket('auditReports');
                            const filename = `nc-reject-doc-${Date.now()}-${fileObj.originalname}`;
                            const uploadStream = bucket.openUploadStream(filename, {
                                contentType: fileObj.mimetype,
                                metadata: { applicationId: id, type: 'ncRejectFile' }
                            });
                            const bufferStream = new Readable();
                            bufferStream.push(fileObj.buffer);
                            bufferStream.push(null);
                            await new Promise((resolve, reject) => {
                                bufferStream.pipe(uploadStream).on('error', reject).on('finish', resolve);
                            });
                            rejectFileUrls.push(`/api/files/${uploadStream.id}`);
                        }

                        if (auditId) {
                            const auditDoc = await auditModel.findById(auditId);
                            if (auditDoc) {
                                auditDoc.ncRejectReason = stepData.rejectReason;
                                auditDoc.ncRejectFiles = rejectFileUrls;
                                auditDoc.ncCorrectionFile = [];
                                await auditDoc.save();
                            }
                        }
                        application.processData.audit.ncRejectReason = stepData.rejectReason;
                        application.processData.audit.ncRejectFiles = rejectFileUrls;
                        application.processData.audit.ncCorrectionFile = [];

                        await sendNotification('NC Corrections Rejected', `Your NC corrections for application (${application.applicationNumber}) were rejected. Reason: ${stepData.rejectReason}. Next Step: Please review the feedback and re-upload your corrections.`, true, 'upload_nc_correction', { auditId: auditId });

                        const companyReject = await userModel.findOne({ registrationNo: application.companyId });
                        if (companyReject) {
                            const recipientsReject = await getCompanyRecipients(application.companyId, companyReject);
                            if (recipientsReject.length > 0) {
                                ncRejectedEmail(
                                    recipientsReject,
                                    companyReject.companyName || companyReject.fullName || 'Valued Client',
                                    application.applicationNumber,
                                    stepData.rejectReason
                                ).catch(err => console.error('Failed to send NC Rejected email to client:', err));
                            }
                        }
                    } else {
                        const normalizeFiles = (val) => Array.isArray(val) ? val.filter(Boolean) : (val ? [val] : []);
                        let auditDoc = auditId ? await auditModel.findById(auditId) : null;
                        if (!auditDoc) {
                            auditDoc = await auditModel.findOne({ applicationId: id, status: { $ne: 'Completed' } });
                        }

                        const docCorrections = normalizeFiles(auditDoc?.ncCorrectionFile);
                        const appCorrections = normalizeFiles(application.processData?.audit?.ncCorrectionFile);

                        if (docCorrections.length === 0 && appCorrections.length === 0) {
                            return res.status(400).json({
                                message: 'Cannot close NC: no CAPA / NC correction document has been uploaded by the client yet.'
                            });
                        }

                        if (auditDoc) {
                            auditDoc.corrections.forEach(c => {
                                c.status = 'Resolved';
                                c.resolvedAt = new Date();
                            });
                            auditDoc.status = 'Accepted';
                            await auditDoc.save();
                        }
                        application.status = 'NC Closed';
                        application.processData.audit.ncClosedAt = new Date();
                        application.processData.audit.subStep = Math.max(application.processData.audit.subStep || 0, 5);
                        application.processStep = Math.max(application.processStep, 7);
                        await sendNotification('Corrections Resolved', `All NC corrections for your application (${application.applicationNumber}) have been verified as closed. Next Step: Your application will proceed to Shari'a Logsheet initiation.`, true, 'view_audit', { auditId: auditId });

                        const company5 = await userModel.findOne({ registrationNo: application.companyId });
                        if (company5) {
                            const recipients5 = await getCompanyRecipients(application.companyId, company5);
                            if (recipients5.length > 0) {
                                ncClosedEmail(
                                    recipients5,
                                    company5.companyName || company5.fullName || 'Valued Client',
                                    application.applicationNumber
                                ).catch(err => console.error('Failed to send NC Closed email to client:', err));
                            }
                        }
                    }
                } else if (subStepNum === 6) {
                    // Sub-step 6: Audit Report uploaded — ONLY by admin
                    if (req.user.role !== 'admin' && req.user.role !== 'super admin') {
                        return res.status(403).json({ message: 'Unauthorized. Only administrators can upload audit reports.' });
                    }
                    const existingAuditId = application.processData?.audit?.auditId;
                    const existingAuditDoc = existingAuditId
                        ? await auditModel.findById(existingAuditId)
                        : await auditModel.findOne({ applicationId: id, status: { $ne: 'Completed' } });
                    const hasOpenNc = Boolean(
                        (application.processData?.audit?.ncReport || application.processData?.audit?.ncReportFile || existingAuditDoc?.ncReport || existingAuditDoc?.status === 'NC Flagged') &&
                        !application.processData?.audit?.ncClosedAt
                    );
                    if (hasOpenNc) {
                        return res.status(400).json({
                            message: 'Cannot complete the audit phase while Non-Conformity (NC) is still open. The client must upload a CAPA / NC correction and the NC must be closed first.'
                        });
                    }
                    if (filePath) {
                        const auditId = application.processData?.audit?.auditId;
                        if (auditId) {
                            await auditModel.findByIdAndUpdate(auditId, {
                                auditReport: filePath,
                                reportUploadedAt: new Date(),
                            });
                        }
                        application.processData.audit.auditReportFile = filePath;
                        await sendNotification('Audit Report Uploaded', `The final audit report for application (${application.applicationNumber}) is now available. Next Step: The admin will review and complete the audit phase.`);
                    }
                    application.status = 'Audited';
                    application.processData.audit.auditReportSubmittedAt = new Date();
                    application.processData.audit.subStep = Math.max(application.processData.audit.subStep || 0, 6);

                    // Mark audit phase as completed (formerly subStep 7)
                    const auditIdForComplete = application.processData?.audit?.auditId;
                    if (auditIdForComplete) {
                        await auditModel.findByIdAndUpdate(auditIdForComplete, {
                            status: 'Audited',
                            completedAt: new Date()
                        });
                    }
                    application.processStep = Math.max(application.processStep, 7);
                    await sendNotification('Audit Phase Completed', `The audit phase for application (${application.applicationNumber}) holds finalized completion status. Next Step: Your application will now be forwarded to the Shari'a Board for review.`, true, 'view_audit', { auditId: application.processData?.audit?.auditId });

                    const companyReport = await userModel.findOne({ registrationNo: application.companyId });
                    if (companyReport) {
                        const reportUrl = buildFileUrl(filePath, req);
                        const recipientsReport = await getCompanyRecipients(application.companyId, companyReport);
                        if (recipientsReport.length > 0) {
                            finalAuditReportUploadedEmail(
                                recipientsReport,
                                companyReport.companyName || companyReport.fullName || 'Valued Client',
                                application.applicationNumber,
                                reportUrl
                            ).catch(err => console.error('Failed to send Final Audit Report Uploaded email to client:', err));
                        }
                    }
                }
                break;
            }
            case 7:
                // Sent to Shari'a Board
                application.status = "With Shari'a Board";
                application.processData.shariaBoardSentAt = new Date();
                application.processStep = Math.max(application.processStep, 8);
                await sendNotification("Shari'a Board Review", `Your application (${application.applicationNumber}) has been sent to the Shari'a Board for final endorsement. Next Step: Await the final decision from the Shari'a Board.`);
                
                const companySharia = await userModel.findOne({ registrationNo: application.companyId });
                if (companySharia) {
                    const recipientsSharia = await getCompanyRecipients(application.companyId, companySharia);
                    if (recipientsSharia.length > 0) {
                        sentToShariaBoardEmail(
                            recipientsSharia,
                            companySharia.companyName || companySharia.fullName || 'Valued Client',
                            application.applicationNumber
                        ).catch(err => console.error('Failed to send Sharia Board email to client:', err));
                    }
                }
                break;
            case 8:
                // Application Successful
                application.status = "Shari'a Board Review";
                application.processData.certificationApprovedAt = new Date();
                application.processStep = Math.max(application.processStep, 9);
                await sendNotification('Application Successful', `Your application (${application.applicationNumber}) is successful for certification. It has been pushed to the final stages. Next Step: Your certificate is now being processed.`);

                const companySuccess = await userModel.findOne({ registrationNo: application.companyId });
                if (companySuccess) {
                    const recipientsSuccess = await getCompanyRecipients(application.companyId, companySuccess);
                    if (recipientsSuccess.length > 0) {
                        applicationSuccessfulEmail(
                            recipientsSuccess,
                            companySuccess.companyName || companySuccess.fullName || 'Valued Client',
                            application.applicationNumber
                        ).catch(err => console.error('Failed to send Application Successful email to client:', err));
                    }
                }
                break;
            case 9:
                // Certificate Processing
                application.status = "Application Successful";
                application.processData.processingStartedAt = new Date();
                application.processStep = Math.max(application.processStep, 10);
                await sendNotification('Certificate Processing', `Certificate processing has started for application (${application.applicationNumber}). Next Step: Your official Halal Certificate will be issued soon.`);

                const companyProcessing = await userModel.findOne({ registrationNo: application.companyId });
                if (companyProcessing) {
                    const recipientsProcessing = await getCompanyRecipients(application.companyId, companyProcessing);
                    if (recipientsProcessing.length > 0) {
                        sendTrackingUpdateEmail(
                            recipientsProcessing,
                            companyProcessing.companyName || companyProcessing.fullName || 'Valued Client',
                            application.applicationNumber,
                            'Certificate Processing',
                            'Certificate processing has started for your application. Your official Halal Certificate will be issued soon. You will receive a notification once it is ready.'
                        ).catch(err => console.error('Failed to send Certificate Processing email to client:', err));
                    }
                }
                break;
            case 10: {
                // Issue Certificate Manual
                const { certNumber, expiryDate } = req.body;

                if (filePaths.length === 0 && (!application.processData.certificateFiles || application.processData.certificateFiles.length === 0)) {
                    return res.status(400).json({ message: 'At least one certificate file is required.' });
                }

                const finalCertNumber = certNumber || application.applicationNumber;
                // Check if a certificate record already exists for this application or certificate number
                let certificate = await certificateModel.findOne({ applicationId: id, status: { $ne: 'Inactive' } }).sort({ createdAt: -1 });
                if (!certificate) {
                    certificate = await certificateModel.findOne({ applicationId: id }).sort({ createdAt: -1 });
                }
                if (!certificate && application.processData?.certificateNumber) {
                    certificate = await certificateModel.findOne({ certificateNumber: application.processData.certificateNumber });
                }
                const isUpdate = Boolean(certificate);

                if (isUpdate && certificate.status === 'Inactive') {
                    return res.status(400).json({
                        message: 'This certificate has an Inactive status and cannot be reuploaded or updated.'
                    });
                }

                const finalFiles = filePaths.length > 0
                    ? filePaths
                    : (application.processData?.certificateFiles && application.processData.certificateFiles.length > 0
                        ? application.processData.certificateFiles
                        : (certificate?.pdfPaths || []));

                const finalFileIds = fileIds.length > 0
                    ? fileIds
                    : (application.processData?.certificateFileIds && application.processData.certificateFileIds.length > 0
                        ? application.processData.certificateFileIds
                        : (certificate?.pdfFileIds || []));

                const finalLabels = labelPaths.length > 0
                    ? labelPaths
                    : (application.processData?.labelFiles && application.processData.labelFiles.length > 0
                        ? application.processData.labelFiles
                        : (certificate?.labelPaths || []));

                const finalLabelIds = labelIds.length > 0
                    ? labelIds
                    : (application.processData?.labelFileIds && application.processData.labelFileIds.length > 0
                        ? application.processData.labelFileIds
                        : (certificate?.labelFileIds || []));

                // Validate uniqueness of certificate number across other certificates
                const existingWithNumber = await certificateModel.findOne({
                    certificateNumber: finalCertNumber,
                    _id: isUpdate ? { $ne: certificate._id } : { $exists: true }
                });
                if (existingWithNumber) {
                    return res.status(400).json({ message: `Certificate number "${finalCertNumber}" is already in use by another certificate.` });
                }

                const products = await productModel.find({ applicationId: id });

                // Preserve Ad-On lineage when issuing a certificate for an Ad-On renewal
                let resolvedCertificateType = application.category;
                if (application.category === 'Renewal Application') {
                    let isAdOnRenewal = application.description?.toLowerCase().includes('ad-on') || false;
                    if (!isAdOnRenewal && application.renewedCertificateId) {
                        const prevCert = await certificateModel.findById(application.renewedCertificateId).select('certificateType remarks applicationId');
                        if (prevCert?.certificateType?.toLowerCase().includes('ad-on') || prevCert?.remarks?.toLowerCase().includes('ad-on')) {
                            isAdOnRenewal = true;
                        } else if (prevCert?.applicationId) {
                            const prevApp = await applicationModel.findById(prevCert.applicationId).select('type category description');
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

                if (isUpdate) {
                    certificate.certificateNumber = finalCertNumber;
                    if (resolvedCertificateType) certificate.certificateType = resolvedCertificateType;
                    if (expiryDate) certificate.expiryDate = new Date(expiryDate);
                    certificate.product = products.map(p => p.name);
                    certificate.applicationId = id;
                    certificate.companyId = application.companyId;
                    if (application.branchId) certificate.branchId = application.branchId;
                    certificate.pdfPaths = finalFiles;
                    certificate.pdfFileIds = finalFileIds;
                    certificate.labelPaths = finalLabels;
                    certificate.labelFileIds = finalLabelIds;
                    certificate.generatedBy = "Admin (Manual - Updated)";
                    await certificate.save();
                } else {
                    certificate = new certificateModel({
                        certificateNumber: finalCertNumber,
                        certificateType: resolvedCertificateType,
                        standard: 'ISO 22000:2018', // Default standard
                        status: 'Active',
                        product: products.map(p => p.name),
                        issueDate: new Date(),
                        expiryDate: expiryDate ? new Date(expiryDate) : new Date(new Date().setFullYear(new Date().getFullYear() + 1)),
                        applicationId: id,
                        companyId: application.companyId,
                        branchId: application.branchId,
                        pdfFileIds: finalFileIds,
                        pdfPaths: finalFiles,
                        labelPaths: finalLabels,
                        labelFileIds: finalLabelIds,
                        generatedBy: "Admin (Manual)"
                    });
                    await certificate.save();
                }

                // Mark all associated products as approved
                await productModel.updateMany(
                    { applicationId: id },
                    { $set: { status: 'approved' } }
                );

                // --- Retire the old (renewed) certificate ---
                // When this application is a renewal, mark the source certificate as Inactive
                // so it no longer appears in the client's renewable certificates list.
                if (!isUpdate) {
                    try {
                        if (application.renewedCertificateId) {
                            // Direct link to the specific old certificate
                            await certificateModel.findByIdAndUpdate(
                                application.renewedCertificateId,
                                { $set: { status: 'Inactive' } }
                            );
                        } else if (application.renewedApplicationId) {
                            // Find the certificate associated with the source application
                            await certificateModel.updateMany(
                                { applicationId: application.renewedApplicationId },
                                { $set: { status: 'Inactive' } }
                            );
                        } else if (application.category === 'Renewal Application') {
                            // Fallback: retire any Expired or Expiring Soon certs on this branch
                            await certificateModel.updateMany(
                                {
                                    companyId: application.companyId,
                                    branchId: application.branchId,
                                    status: { $in: ['Expired', 'Expiring Soon', 'Active', 'Renewal'] },
                                    _id: { $ne: certificate._id }
                                },
                                { $set: { status: 'Inactive' } }
                            );
                        }
                    } catch (retireErr) {
                        console.error('Failed to retire old certificate on renewal issuance:', retireErr);
                    }
                }

                application.processData.certificateFiles = finalFiles;
                application.processData.certificateFileIds = finalFileIds;
                application.processData.certificateNumber = finalCertNumber;
                application.processData.certificateStatus = certificate.status;
                if (expiryDate) {
                    application.processData.certificateExpiryDate = expiryDate;
                }
                if (labelPaths.length > 0 || !application.processData.labelFiles) {
                    application.processData.labelFiles = finalLabels;
                    application.processData.labelFileIds = finalLabelIds;
                }
                if (!application.processData.issuedAt) {
                    application.processData.issuedAt = new Date();
                }
                application.processData.certificateUpdatedAt = new Date();
                application.status = 'Issued';
                application.processStep = 10;

                const notificationTitle = isUpdate ? 'Certificate Updated' : 'Certificate Issued';
                const notificationMsg = isUpdate
                    ? `Your Halal Certificate (${finalCertNumber}) has been updated. Next Step: Log into your dashboard to view and download your updated certificate.`
                    : `Congratulations! Your Halal Certificate (${finalCertNumber}) has been successfully issued. Next Step: Log into your dashboard to view and download your certificate and Halal Logo.`;

                await sendNotification(notificationTitle, notificationMsg);

                const companyIssued = await userModel.findOne({ registrationNo: application.companyId });
                if (companyIssued) {
                    const recipientsIssued = await getCompanyRecipients(application.companyId, companyIssued);
                    if (recipientsIssued.length > 0) {
                        certificateIssuedEmail(
                            recipientsIssued,
                            companyIssued.companyName || companyIssued.fullName || 'Valued Client',
                            application.applicationNumber
                        ).catch(err => console.error('Failed to send Certificate Issued email to client:', err));
                    }
                }
                break;
            }
            default:
                return res.status(400).json({ message: 'Invalid step number' });
        }

        application.markModified('processData');
        await application.save();
        res.json({ status: 'success', application });
    } catch (error) {
        console.error('Process step error:', error);
        res.status(500).json({ message: error.message });
    }
}];

module.exports = {
    getApplications,
    getApplication,
    createApplication,
    updateApplication,
    deleteApplication,
    getRenewalApplications,
    searchApplications,
    rejectApplication,
    acceptApplication,
    renewApplication,
    requestApplicationEdit,
    respondToEditRequest,
    updateProcessStep,
    processUpload
};
