const { default: mongoose } = require("mongoose");
const userModel = require("../Models/user");
const generateRandomString = require("../Utils/generateRandomString");
const { getGridFSBucket } = require('../Config/connectToDb');
const { Readable } = require('stream');
const bcrypt = require("bcryptjs");
const sendVerificationEmail = require("../Services/Nodemailer/sendVerificationEmail");
const sendVerificationEmailToAdmin = require("../Services/Nodemailer/sendVerificationEmailToAdmin");
const BulkEmailLog = require("../Models/bulkEmailLog");
const { runBulkEmailJob, enqueueBulkEmailJob, isJobActiveOrQueued } = require("../Services/Nodemailer/bulkEmailQueue");
const { uploadToHybridStorage } = require("../Utils/fileUpload");
const certificateModel = require("../Models/certificate");
const invoiceModel = require("../Models/invoice");
const applicationModel = require("../Models/application");

const getAllUsers = async (req, res, next) => {
    const query = req.query;

    try {
        let filter = {};
        
        if (query.companyId) {
            filter.registrationNo = query.companyId;
        }
        
        if(query.role){
            filter.role = query.role
        }else{
            filter.role = "company";
        }

        // filter.isUnderCompany = true

        if(query.isUnderCompany){
            filter.isUnderCompany = query.isUnderCompany
        }

        // You might also want to exclude sensitive fields
        const users = await userModel.find(filter).select('-password -__v');
        
        // Return empty array instead of 404 if no users found
        res.status(200).json({
            status: 'success',
            message: users.length > 0 ? "Users fetched successfully!" : "No users found",
            count: users.length,
            users
        });

    } catch (error) {
        console.error("Error fetching all users:", error.message);
        next(error);
    }
}



const getUserById = async (req, res, next) => {
    const { id } = req.params;
    
    try {
        // 1. Add validation for the ID
        if (!id || !mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid user ID format"
            });
        }

        const findUser = await userModel.findById(id);
        
        // 2. Check if user exists
        if (!findUser) {
            return res.status(404).json({
                status: "error",
                message: "User not found"
            });
        }

        // 3. Create user object - Consider what you need to expose
        const user = {
            companyName: findUser.companyName,
            fullName: findUser.fullName, // You might want to include this
            email: findUser.email,
            id: findUser._id,
            image: findUser.authImage,
            contact: findUser.contact || findUser.companyContact,
            companyContact: findUser.companyContact || findUser.contact,
            registrationNo: findUser.registrationNo,
            address: findUser.address,
            lga: findUser.lga,
            city: findUser.city,
            state: findUser.state,
            position: findUser.position,
            positionTitle: findUser.positionTitle || findUser.position,
            website: findUser.website,
            role: findUser.role,
            status: findUser.status, // Add status field if it exists
            isVerified: findUser.isVerified,
            isBuilder: findUser.isBuilder,
            privileges: findUser.privileges,
            signatureImage: findUser.signatureImage,
            signatureName: findUser.signatureName,
            signatureTitle: findUser.signatureTitle,
            createdAt: findUser.createdAt,
            updatedAt: findUser.updatedAt
        };

        res.status(200).json({
            status: 'success',
            message: "User fetched successfully!",
            user
        });

    } catch (error) {
        console.error("Error fetching user:", error); // Better error logging        
        next(error);
    }
}

const createUser = async (req, res, next)=>{
    // const file = req.file.path
    const {fullName, email, password, department} = req.body
    const id = req.user.id
    try {
        const company = await userModel.findById(id)
        // console.log(company);
        
        // if (!req.file || !req.file.path) {
        //     return res.status(400).json({
        //         status: "error",
        //         message: "Image upload failed or missing",
        //     });
        // }
        const formattedEmail = email ? email.trim().toLowerCase() : "";
        const existingUser = await userModel.findOne({ email: formattedEmail });
        if (existingUser) {
            return res.status(400).json({
                status: "error",
                message: "User with this email already exists",
            });
        }

        const salt = await bcrypt.genSalt(10)
        const hashedPassword = await bcrypt.hash(password, salt)

        const token = generateRandomString(8)
        const verificationExp = Date.now() + 300000

        const user = await userModel.create({...company, email: formattedEmail, fullName, department, password: hashedPassword, registrationNo: company.registrationNo, isUnderCompany: true, companyName: company.companyName, verificationToken: token, verificationExp})
        
        if(!user){
            return res.status(404).json({
                status: "error",
                message: "could not sign up"
            })
        }
        
        const firstName = fullName.split(" ")[0]
        await sendVerificationEmail(email, firstName.toUpperCase(), token)

        res.status(202).json({
            status: "success",
            message: "Sign up successful",
            user
        })

    } catch (error) {
        console.error("Error creating user:", error.message);
        next(error)      
    }
}


// findByIdAndUpdate(id, body)
const updateUser = async (req, res, next) => {
    const { id } = req.params;
    
    try {
        const isAdmin = req.user?.role === 'admin' || req.user?.role === 'super admin';
        const isSelf = req.user?._id?.toString() === id;

        // Only allow admin OR the user themselves to update
        if (!isAdmin && !isSelf) {
            return res.status(403).json({
                status: "error",
                message: "Unauthorized: you can only update your own profile",
            });
        }

        let authImagePath = undefined;

        if (req.file) {
            const uploadResult = await uploadToHybridStorage(
                req.file, 
                'profile-images', 
                'profileImages', 
                { userId: id }
            );
            
            if (uploadResult.fileUrl.startsWith('/api/files/')) {
                authImagePath = `${req.protocol}://${req.get('host')}${uploadResult.fileUrl}`;
            } else {
                authImagePath = uploadResult.fileUrl;
            }
        }

        const updatedFields = { ...req.body };

        // Non-admins cannot escalate privileges or change sensitive fields
        if (!isAdmin) {
            delete updatedFields.isVerified;
            delete updatedFields.role;
            delete updatedFields.registrationNo;
            delete updatedFields.privileges;
            delete updatedFields.isBuilder;
            delete updatedFields.position; // Users cannot edit system position
        }

        if (req.body.positionTitle !== undefined) {
            updatedFields.positionTitle = req.body.positionTitle;
        }

        if (authImagePath) {
            updatedFields.authImage = authImagePath;
        }

        const updatedUser = await userModel.findByIdAndUpdate(id, updatedFields, { new: true });

        if (!updatedUser) {
            return res.status(400).json({
                status: "error",
                message: "User not updated",
            });
        }

        // If a sub-user updated company profile details (like address), sync them to the parent company
        if (updatedUser.isUnderCompany && updatedUser.registrationNo) {
            const companyFields = {};
            ['address', 'lga', 'city', 'state', 'country', 'companyName', 'companyContact', 'website'].forEach(field => {
                if (updatedFields[field] !== undefined) {
                    companyFields[field] = updatedFields[field];
                }
            });
            if (Object.keys(companyFields).length > 0) {
                await userModel.updateOne(
                    { registrationNo: updatedUser.registrationNo, isUnderCompany: false },
                    { $set: companyFields }
                );
            }
        }

        res.status(200).json({
            status: 'success',
            message: "User updated!",
            user: updatedUser
        });
    } catch (error) {
        console.error(error);
        next(error);
    }
};

const updateAdmin = async (req, res, next)=>{
    const {id} = req.params
    try{
        if(req.user.role !== "super admin" && req.user.role !== "admin"){
            return res.status(400).json({
                status: "error",
                message: "UnAuthorized, Only the super admin can update admin",
            });
        }
        
        delete req.body.password;
        const updatedUser = await userModel.findByIdAndUpdate(id, req.body, {new: true})
        
        if(!updatedUser){
            return res.status(404).json({
                status: "error",
                message: "User not updated",
            });
        }
        res.status(200).json({
            status: 'success',
            message: "User updated!",
            user: updatedUser
        });
    }catch(error){
        console.error(error);
        next(error);
    }
}

// findByIdAndDelete(id)

const deleteUser = async (req, res, next)=>{
    const {id} = req.params
    try{
        // check if user exist
        const user = await userModel.findById(id)
        if(!user){
            return res.status(404).json({
                status: "error",
                message: "user not found"
            })
        }
        
        if(req.user.isUnderCompany){
            return res.status(400).json({
                status: "error",
                message: "UnAuthorized, Only the main user with company can delete user"
            })
        }
        if(user.id === req.user.id){
            return res.status(400).json({
                status: "error",
                message: "You cannot delete yourself"
            })
        }
        await userModel.findByIdAndDelete(id)
        res.status(200).json({
            status: "success",
            message: "user has been deleted"
        })
    } catch(error) {
        console.error("Error deleting user:", error.message);
        next(error);
    }
}

const deleteAdmin = async (req, res, next)=>{
    const {id} = req.params
    try{
        // check if user exist
        const user = await userModel.findById(id)
        
        if(!user){
            return res.status(404).json({
                status: "error",
                message: "admin not found"
            })
        }

        if (user.role === "super admin" && req.user.role !== "super admin") {
            return res.status(400).json({
                status: "error",
                message: "Only a super admin can delete another super admin"
            })
        }
        
        if(user.id === req.user.id){
            return res.status(400).json({
                status: "error",
                message: "You cannot delete yourself"
            })
        }
        await userModel.findByIdAndDelete(id)
        res.status(200).json({
            status: "success",
            message: "admin has been deleted"
        })
    } catch(error) {
        console.error("Error deleting admin:", error.message);
        next(error);
    }
}

const createAdmin = async (req, res, next)=>{
    // const file = req.file.path
    const {fullName, email, password, contact} = req.body
    // const id = req.user.id
    try {
        if(req.user.role !== "super admin"){
            return res.status(400).json({
                status: "error",
                message: "UnAuthorized. You are not an super admin",
            });
        }
        // const company = await userModel.findById(id)

        const formattedEmail = email ? email.trim().toLowerCase() : "";
        const existingUser = await userModel.findOne({ email: formattedEmail });

        if (existingUser) {
            return res.status(400).json({
                status: "error",
                message: "User with this email already exists",
            });
        }

        const salt = await bcrypt.genSalt(10)
        const hashedPassword = await bcrypt.hash(password, salt)

        const { privileges } = req.body
        const admin = await userModel.create({ email: formattedEmail, fullName, role: "admin", contact, password: hashedPassword, isVerified: true, verificationToken: null, verificationExp: null, privileges })
        
        if(!admin){
            return res.status(404).json({
                status: "error",
                message: "could not sign up"
            })
        }

        res.status(201).json({
            status: "success",
            message: "Admin created successfully",
            admin
        })

    } catch (error) {
        console.error("Error creating admin:", error.message);
        next(error)      
    }
}

const getAllAdmin = async (req, res, next) => {
  try {
    
    
    if (req.user.role !== "super admin" && req.user.role !== "admin") {
      return res.status(403).json({
        status: "error",
        message: "You must be an admin to perform this action.",
      });
    }

    const ROLES = {
        ADMIN : "admin",
        SUPER_ADMIN : "super admin"
    }


    const users = await userModel
      .find({
        role: { $in: [ROLES.ADMIN, ROLES.SUPER_ADMIN] }
      })
      .select("-password -__v");

    res.status(200).json({
      status: "success",
      message: users.length
        ? "Admins fetched successfully!"
        : "No admins found",
      count: users.length,
      users,
    });
  } catch (error) {
    console.error("Error fetching all admins:", error.message);
    next(error);
  }
};

const uploadSignature = async (req, res) => {
    try {
        const { signatureName, signatureTitle } = req.body;
        const updateData = {};
        
        if (signatureName) updateData.signatureName = signatureName;
        if (signatureTitle) updateData.signatureTitle = signatureTitle;

        if (req.file) {
            const bucket = getGridFSBucket('userSignatures');
            const filename = `sig-${req.user.id}-${Date.now()}-${req.file.originalname}`;
            const uploadStream = bucket.openUploadStream(filename, {
                contentType: req.file.mimetype,
                metadata: { userId: req.user.id }
            });

            const bufferStream = new Readable();
            bufferStream.push(req.file.buffer);
            bufferStream.push(null);

            bufferStream.pipe(uploadStream)
                .on('error', (error) => res.status(500).json({ message: error.message }))
                .on('finish', async () => {
                    updateData.signatureImage = `/files/userSignatures/${filename}`;
                    await userModel.findByIdAndUpdate(req.user.id, updateData);
                    return res.status(200).json({ status: 'success', signatureImage: updateData.signatureImage });
                });
        } else {
            // No file uploaded, just update text credentials
            if (Object.keys(updateData).length === 0) {
                return res.status(400).json({ message: "No signature file or credentials provided to update" });
            }
            await userModel.findByIdAndUpdate(req.user.id, updateData);
            return res.status(200).json({ status: 'success', message: "Credentials updated successfully" });
        }
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

const getClientList = async (req, res, next) => {
    const { status, search } = req.query;

    try {
        let userFilter = { role: "company", isUnderCompany: false };
        if (search) {
            userFilter.companyName = { $regex: search, $options: "i" };
        }

        let users = await userModel.find(userFilter).select("companyName email registrationNo");

        if (status === "AwaitingProofOfPayment") {
            const [pendingInvoices, pendingApps] = await Promise.all([
                invoiceModel.find({
                    status: { $in: ["Issued", "Invoice Sent", "Proof Rejected"] },
                    $or: [
                        { proofOfPayment: { $exists: false } },
                        { proofOfPayment: null },
                        { proofOfPayment: "" }
                    ]
                }).select("userId").populate("userId", "registrationNo companyId"),
                applicationModel.find({
                    status: "Invoice Sent",
                    $or: [
                        { "processData.proofOfPayment": { $exists: false } },
                        { "processData.proofOfPayment": null },
                        { "processData.proofOfPayment": "" }
                    ]
                }).select("company companyId")
            ]);

            const targetIds = new Set();
            const targetRegNos = new Set();

            pendingInvoices.forEach(inv => {
                if (inv.userId?._id) targetIds.add(inv.userId._id.toString());
                else if (inv.userId) targetIds.add(inv.userId.toString());
                if (inv.userId?.registrationNo) targetRegNos.add(inv.userId.registrationNo.toLowerCase());
                if (inv.userId?.companyId) targetRegNos.add(inv.userId.companyId.toLowerCase());
            });

            pendingApps.forEach(app => {
                if (app.company) targetIds.add(app.company.toString());
                if (app.companyId) targetRegNos.add(app.companyId.toLowerCase());
            });

            users = users.filter(u =>
                targetIds.has(u._id.toString()) ||
                (u.registrationNo && targetRegNos.has(u.registrationNo.toLowerCase()))
            );
        } else if (status) {
            const certs = await certificateModel.find({ status }).select("companyId");
            const companyIdsLower = certs.map(c => c.companyId?.toLowerCase());
            users = users.filter(u => companyIdsLower.includes(u.registrationNo?.toLowerCase()));
        }

        res.status(200).json({
            status: "success",
            count: users.length,
            users
        });
    } catch (error) {
        next(error);
    }
};

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SYNC_BULK_EMAIL_THRESHOLD = 5;
const STALE_JOB_WINDOW_MS = 15 * 60 * 1000;

const assertAdminRole = (req, res) => {
    const role = req?.user?.role?.toLowerCase()?.trim();
    if (role !== "admin" && role !== "super admin") {
        res.status(403).json({ message: "You must be an admin or super admin to access this route" });
        return false;
    }
    return true;
};

const partitionEmails = (emails) => {
    const validEmails = [];
    const invalidEmails = [];
    const seen = new Set();

    for (const raw of emails || []) {
        if (typeof raw !== "string") continue;
        const email = raw.trim().toLowerCase();
        if (!email || seen.has(email)) continue;
        seen.add(email);
        if (EMAIL_REGEX.test(email)) {
            validEmails.push(email);
        } else {
            invalidEmails.push(email);
        }
    }

    return { validEmails, invalidEmails };
};

const createAndDispatchBulkEmailJob = async ({
    subject,
    content,
    validEmails,
    invalidEmails,
    user,
    parentJobId = null,
    res
}) => {
    const preFailed = invalidEmails.map((email) => ({
        email,
        error: "Invalid email address format",
        attempts: 0,
        failedAt: new Date()
    }));

    const allRecipients = [...validEmails, ...invalidEmails];
    const job = await BulkEmailLog.create({
        subject: String(subject).trim(),
        content: String(content),
        sentBy: {
            adminId: user?._id,
            adminName: user?.fullName || user?.companyName || "",
            adminEmail: user?.email || ""
        },
        parentJobId,
        status: "queued",
        totalCount: allRecipients.length,
        processedCount: preFailed.length,
        sentCount: 0,
        failedCount: preFailed.length,
        recipients: allRecipients,
        sentEmails: [],
        failedRecipients: preFailed
    });

    if (validEmails.length <= SYNC_BULK_EMAIL_THRESHOLD) {
        const finalJob = await runBulkEmailJob(job._id);
        if (finalJob.sentCount === 0 && finalJob.failedCount > 0) {
            return res.status(502).json({
                status: "failed",
                async: false,
                message: finalJob.failedRecipients?.[0]?.error || "Failed to send email",
                job: finalJob
            });
        }

        const msg =
            finalJob.failedCount > 0
                ? `Sent to ${finalJob.sentCount} of ${finalJob.totalCount} recipients (${finalJob.failedCount} failed)`
                : `Email sent to ${finalJob.sentCount} recipient${finalJob.sentCount === 1 ? "" : "s"}`;

        return res.status(200).json({
            status: finalJob.status === "partial" ? "partial" : "success",
            async: false,
            message: msg,
            job: finalJob
        });
    }

    enqueueBulkEmailJob(job._id);
    return res.status(202).json({
        status: "queued",
        async: true,
        message: `Queued bulk email to ${validEmails.length} recipient${validEmails.length === 1 ? "" : "s"}. Sending safely in the background (~2 seconds per email).`,
        job
    });
};

const sendBulkClientEmail = async (req, res, next) => {
    const { emails, subject, content } = req.body;

    try {
        if (!emails || !Array.isArray(emails) || emails.length === 0) {
            return res.status(400).json({ message: "No recipients provided" });
        }
        if (!subject || !content) {
            return res.status(400).json({ message: "Subject and content are required" });
        }
        if (!assertAdminRole(req, res)) return;

        const { validEmails, invalidEmails } = partitionEmails(emails);
        if (validEmails.length === 0) {
            return res.status(400).json({ message: "No valid recipient email addresses provided" });
        }

        return await createAndDispatchBulkEmailJob({
            subject,
            content,
            validEmails,
            invalidEmails,
            user: req.user,
            res
        });
    } catch (error) {
        next(error);
    }
};

const getBulkEmailJobs = async (req, res, next) => {
    try {
        if (!assertAdminRole(req, res)) return;

        const requestedLimit = parseInt(req.query.limit, 10);
        const limit = Number.isFinite(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, 50) : 15;

        const jobs = await BulkEmailLog.find()
            .select("-content -recipients -sentEmails -failedRecipients")
            .sort({ createdAt: -1 })
            .limit(limit)
            .lean();

        res.status(200).json({
            status: "success",
            count: jobs.length,
            jobs
        });
    } catch (error) {
        next(error);
    }
};

const getBulkEmailJobById = async (req, res, next) => {
    try {
        if (!assertAdminRole(req, res)) return;

        const { id } = req.params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ message: "Invalid bulk email job ID" });
        }

        const job = await BulkEmailLog.findById(id).lean();
        if (!job) {
            return res.status(404).json({ message: "Bulk email job not found" });
        }

        res.status(200).json({
            status: "success",
            job
        });
    } catch (error) {
        next(error);
    }
};

const retryBulkEmailJob = async (req, res, next) => {
    try {
        if (!assertAdminRole(req, res)) return;

        const { id } = req.params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ message: "Invalid bulk email job ID" });
        }

        const original = await BulkEmailLog.findById(id).lean();
        if (!original) {
            return res.status(404).json({ message: "Bulk email job not found" });
        }

        const isRecentlyActive =
            ["queued", "in_progress"].includes(original.status) &&
            original.updatedAt &&
            Date.now() - new Date(original.updatedAt).getTime() < STALE_JOB_WINDOW_MS;

        if (isJobActiveOrQueued(original._id) || isRecentlyActive) {
            return res.status(409).json({
                message: "This bulk email job is currently still sending. Wait for it to finish before retrying."
            });
        }

        const sentSet = new Set((original.sentEmails || []).map((e) => String(e).toLowerCase()));
        const failedSet = new Set((original.failedRecipients || []).map((f) => String(f.email).toLowerCase()));

        const failedEmails = (original.failedRecipients || []).map((f) => f.email);
        // Include any recipients left unsent if the server restarted mid-job
        const unsentEmails = (original.recipients || []).filter((email) => {
            const lower = String(email).toLowerCase();
            return !sentSet.has(lower) && !failedSet.has(lower);
        });

        const { validEmails, invalidEmails } = partitionEmails([...failedEmails, ...unsentEmails]);
        if (validEmails.length === 0) {
            return res.status(400).json({
                message:
                    invalidEmails.length > 0
                        ? "Only malformed email addresses remain; fix them before resending."
                        : "There are no failed or unsent recipients to retry for this job."
            });
        }

        return await createAndDispatchBulkEmailJob({
            subject: original.subject,
            content: original.content,
            validEmails,
            invalidEmails,
            user: req.user,
            parentJobId: original._id,
            res
        });
    } catch (error) {
        next(error);
    }
};

module.exports = {
    getAllUsers,
    getUserById,
    updateUser,
    createUser,
    getAllAdmin,
    createAdmin,
    deleteUser,
    deleteAdmin,
    updateAdmin,
    uploadSignature,
    getClientList,
    sendBulkClientEmail,
    getBulkEmailJobs,
    getBulkEmailJobById,
    retryBulkEmailJob
}