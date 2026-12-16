// user
// user.role === "seller"
const isAdmin = (req, res, next)=>{
    const role = req.user?.role?.toLowerCase()?.trim();
    if (role !== 'admin' && role !== 'super admin'){
        return res.status(403).json({
            status: "error",
            message: "You must be an admin to perform this action."
        })
    }
    next()
}

module.exports = isAdmin