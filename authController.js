const jwt = require('jsonwebtoken');
const dbAdmin = require('./adminSchema');
const bcrypt = require('bcrypt');
const validator = require('validator');

 signToken=(id)=>{
   return jwt.sign({id},process.env.JWT_SECRET,{
        expiresIn:process.env.JWT_EXPIRES_IN
    }
    );
}
exports.signToken=signToken
exports.login=(async(req,res,next)=>{
    //email and passwod check

    const {email,password}=req.body
    if(!email||!password){
        return res.status(400).json({
            status:'failed',
            message:'please provide email and password'
        })
    }
    //check if the user exists and the password is correct
   const checkUser = await dbAdmin
    .findOne({ email })
    .select("+password");


if (!checkUser) {
    return res.status(401).json({
        status: "failed",
        message: "Invalid email or password."
    });
}


// Check whether the stored password is already bcrypt-hashed.
const isBcryptPassword =
    /^\$2[aby]\$\d{2}\$/.test(checkUser.password || "");


// Verify bcrypt passwords or legacy plaintext passwords.
let passwordMatches = false;

if (isBcryptPassword) {

    passwordMatches = await bcrypt.compare(
        password,
        checkUser.password
    );

} else {

    passwordMatches =
        password === checkUser.password;

}


if (!passwordMatches) {
    return res.status(401).json({
        status: "failed",
        message: "Invalid email or password."
    });
}


// Automatically migrate legacy plaintext passwords.
if (!isBcryptPassword) {

    const hashedPassword = await bcrypt.hash(password, 12);

    await dbAdmin.updateOne(
        { _id: checkUser._id },
        {
            $set: {
                password: hashedPassword
            }
        }
    );

}


        // send the token
        const token=signToken(checkUser._id);

            res.cookie('token',token,{  

                  httpOnly: true,
            secure: true,
            sameSite: 'none',
            path: '/',
            maxAge: 7 * 24 * 60 * 60 * 1000
            })
            res.status(200).json({
                status:'success',
                message:'Logged In successfully'
            })
           
})


// ============================================================
// CENTRAL API PERMISSION MAP
// ============================================================

const routePermissions = {
    "GET /backups/generation": null,
    "GET /backups": "__admin_only__",
    "GET /backups/health": "__admin_only__",
    "POST /backups": "__admin_only__",
    "POST /backups/device": "__admin_only__",
    "DELETE /backups/device/:id": "__admin_only__",
    "PUT /backups/schedule": "__admin_only__",
    "GET /backups/:id/preview": "__admin_only__",
    "GET /backups/:id/part/:index": "__admin_only__",
    "POST /backups/import/:upload/:index/:total": "__admin_only__",
    "POST /backups/:id/restore": "__admin_only__",

    // ------------------------------
    // DASHBOARD
    // ------------------------------

    "GET /dashboard": "dashboard:read",


    // ------------------------------
    // CATEGORIES
    // ------------------------------

    "GET /categories": "categories:read",
    "POST /categories": "categories:create",
    "PUT /categories/:id": "categories:update",
    "DELETE /categories/:id": "categories:delete",


    // ------------------------------
    // PRODUCTS
    // ------------------------------

    "GET /products": "products:read",
    "POST /products": "products:create",
    "PUT /products/:id": "products:update",
    "DELETE /products/:id": "products:delete",


    // ------------------------------
    // SALESMEN
    // ------------------------------

    "GET /Allsalesmen": "salesmen:read",
    "GET /oneSalesman": "salesmen:read",
    "POST /salesmen": "salesmen:create",
    "PUT /salesmen/:id": "salesmen:update",
    "DELETE /salesmen/:id": "salesmen:delete",


    // ------------------------------
    // SUPPLIERS
    // ------------------------------

    "GET /suppliers": "suppliers:read",
    "GET /suppliers/:id": "suppliers:read",
    "POST /suppliers": "suppliers:create",
    "PATCH /suppliers/:id": "suppliers:update",
    "DELETE /suppliers/:id": "suppliers:delete",

    "GET /suppliers/recent-invoices": "suppliers:read",
    "GET /suppliers/:id/invoices": "suppliers:read",
    "GET /suppliers/:id/products": "suppliers:read",


    // ------------------------------
    // INVOICES
    // ------------------------------

    "GET /invoices": "invoices:read",
    "GET /invoice/:id": "invoices:read",
    "GET /summary": "invoices:read",
    "GET /salesman/:salesmanId/latest-invoice": "invoices:read",

    "POST /invoices": "invoices:create",
    "PUT /invoice/:id/update-last": "invoices:update",


    // ------------------------------
    // EXPENSES
    // ------------------------------

    "GET /expenses": "expenses:read",
    "POST /expenses": "expenses:create",
    "PUT /expenses/:id": "expenses:update",
    "DELETE /expenses/:id": "expenses:delete",


    // ------------------------------
    // EXPENSE PROFILES
    // ------------------------------

    "GET /expense-profiles": "expenseProfiles:read",
    "GET /expense-profiles/:id": "expenseProfiles:read",
    "POST /expense-profiles": "expenseProfiles:create",
    "PUT /expense-profiles/:id": "expenseProfiles:update",
    "DELETE /expense-profiles/:id": "expenseProfiles:delete",


    // ------------------------------
    // EXPENSE PAYMENTS
    // ------------------------------

    "GET /expense-payments": "expensePayments:read",
    "POST /expense-payments": "expensePayments:create",
    "PUT /expense-payments/:id": "expensePayments:update",
    "DELETE /expense-payments/:id": "expensePayments:delete",



    // ------------------------------
// EMPLOYEE MANAGEMENT
// ADMIN ONLY
// ------------------------------

"GET /employees": "__admin_only__",
"GET /employees/:id": "__admin_only__",
"POST /employees": "__admin_only__",
"PATCH /employees/:id/permissions": "__admin_only__",



  // AUTHENTICATED USER

"GET /getMe": null,



"PATCH /getMe": null,
"PATCH /change-password": null,


// COMPANY SETTINGS
// All authenticated users can read company settings.
"GET /company-settings": null,

// Only admins can update company and bill settings.
"PUT /company-settings": "__admin_only__"

};


// ============================================================
// FIND REQUIRED PERMISSION FOR AN API ROUTE
// ============================================================

function getRequiredPermission(req) {

    const method =
        req.method.toUpperCase() === "HEAD"
            ? "GET"
            : req.method.toUpperCase();

    const routePath =
        req.route?.path;

    if (typeof routePath !== "string") {
        return undefined;
    }

    const routeKey =
        `${method} ${routePath}`;

    if (
        Object.prototype.hasOwnProperty.call(
            routePermissions,
            routeKey
        )
    ) {
        return routePermissions[routeKey];
    }

    // undefined means the route has no permission mapping.
    return undefined;
}

// ============================================================
// AUTHENTICATION + CENTRAL PERMISSION CHECK
// ============================================================

exports.protect = async (req, res, next) => {

    try {

        // ----------------------------------------
        // 1. GET AUTHENTICATION TOKEN
        // ----------------------------------------

        const token = req.cookies?.token;

        if (!token) {
            return res.status(401).json({
                status: "failed",
                message: "You are not logged in."
            });
        }


        // ----------------------------------------
        // 2. VERIFY TOKEN
        // ----------------------------------------

        const decoded = jwt.verify(
            token,
            process.env.JWT_SECRET
        );


        // ----------------------------------------
        // 3. GET CURRENT USER FROM DATABASE
        // ----------------------------------------

        const freshUser = await dbAdmin.findById(
            decoded.id
        );

        if (!freshUser) {
            return res.status(401).json({
                status: "failed",
                message: "The user no longer exists."
            });
        }


        // ----------------------------------------
        // 4. ATTACH USER TO REQUEST
        // ----------------------------------------

        req.user = freshUser;


        // ----------------------------------------
        // 5. FIND REQUIRED API PERMISSION
        // ----------------------------------------

        const requiredPermission =
            getRequiredPermission(req);


        // Reject protected routes missing from
        // the central permission configuration.

        if (requiredPermission === undefined) {
            return res.status(403).json({
                status: "failed",
                message: "Permission configuration is missing for this API."
            });
        }


        // ----------------------------------------
        // 6. ADMIN HAS FULL ACCESS
        // ----------------------------------------

        if (req.user.role === "admin") {
            return next();
        }


        // ----------------------------------------
// ADMIN-ONLY ENDPOINTS
// ----------------------------------------

if (requiredPermission === "__admin_only__") {
    return res.status(403).json({
        status: "failed",
        message: "Administrator access is required."
    });
}


        // ----------------------------------------
        // 7. GETME NEEDS ONLY AUTHENTICATION
        // ----------------------------------------

        if (requiredPermission === null) {
            return next();
        }


        // ----------------------------------------
        // 8. VERIFY EMPLOYEE ROLE
        // ----------------------------------------

        if (req.user.role !== "employee") {
            return res.status(403).json({
                status: "failed",
                message: "Access denied."
            });
        }


        // ----------------------------------------
        // 9. CHECK ASSIGNED PERMISSIONS
        // ----------------------------------------

        const permissions =
            Array.isArray(req.user.permissions)
                ? req.user.permissions
                : [];

        if (!permissions.includes(requiredPermission)) {
            return res.status(403).json({
                status: "failed",
                message: "You do not have permission to access this resource."
            });
        }


        // ----------------------------------------
        // 10. ACCESS GRANTED
        // ----------------------------------------

        return next();

    }
    catch (error) {

        // Invalid or expired JWT
        if (
            error.name === "JsonWebTokenError" ||
            error.name === "TokenExpiredError" ||
            error.name === "NotBeforeError"
        ) {
            return res.status(401).json({
                status: "failed",
                message: "Your session is invalid or has expired."
            });
        }

        console.error(
            "Authentication/Permission Error:",
            error
        );

        return res.status(500).json({
            status: "failed",
            message: "Unable to verify access."
        });

    }

};

// ============================================================
// ROLE-BASED PERMISSION CHECK
// ============================================================

exports.authorize = (permission) => {

    return (req, res, next) => {

        // User must already be authenticated.
        if (!req.user) {
            return res.status(401).json({
                status: "failed",
                message: "Authentication required."
            });
        }

        // Admin has full access.
        if (req.user.role === "admin") {
            return next();
        }

        // Only employees can use assigned permissions.
        if (req.user.role !== "employee") {
            return res.status(403).json({
                status: "failed",
                message: "Access denied."
            });
        }

        const permissions =
            Array.isArray(req.user.permissions)
                ? req.user.permissions
                : [];

        // Check the employee's assigned permission.
        if (!permissions.includes(permission)) {
            return res.status(403).json({
                status: "failed",
                message: "You do not have permission to perform this action."
            });
        }

        next();
    };

};


// ============================================================
// GET CURRENT LOGGED-IN USER
// ============================================================

exports.GetMe = async (req, res, next) => {

    try {

        if (!req.user) {
            return res.status(401).json({
                status: "failed",
                message: "Authentication required."
            });
        }

        const user = {
            _id: req.user._id,
            name: req.user.name,
            email: req.user.email,
            phone: req.user.phone || "",
            role: req.user.role,

            permissions: Array.isArray(req.user.permissions)
                ? req.user.permissions
                : []
        };

        return res.status(200).json(user);

    }
    catch (error) {

        console.error("GetMe Error:", error);

        return res.status(500).json({
            status: "failed",
            message: "Unable to fetch user information."
        });

    }

};



// ============================================================
// UPDATE CURRENT LOGGED-IN USER PROFILE
// ============================================================

exports.UpdateMe = async (req, res) => {

    try {

        const body = req.body || {};

        // Read only the permitted profile fields.
        const name =
            typeof body.name === "string"
                ? body.name.trim()
                : "";

        const email =
            typeof body.email === "string"
                ? body.email.trim().toLowerCase()
                : "";

        const phone =
            typeof body.phone === "string"
                ? body.phone.trim()
                : "";


        // Validate name.
        if (name.length < 6 || name.length > 40) {
            return res.status(400).json({
                status: "failed",
                message: "Name must contain between 6 and 40 characters."
            });
        }


        // Validate email.
        if (!validator.isEmail(email)) {
            return res.status(400).json({
                status: "failed",
                message: "Please provide a valid email address."
            });
        }


        // Validate phone.
        if (phone.length > 30) {
            return res.status(400).json({
                status: "failed",
                message: "Phone number cannot exceed 30 characters."
            });
        }


        // Update only the authenticated user's own record.
        const updatedUser = await dbAdmin.findByIdAndUpdate(
            req.user._id,

            {
                $set: {
                    name,
                    email,
                    phone
                }
            },

            {
                new: true,
                runValidators: true
            }
        ).select("name email phone role permissions");


        if (!updatedUser) {
            return res.status(404).json({
                status: "failed",
                message: "User account not found."
            });
        }


        return res.status(200).json({

            status: "success",

            message: "Account information updated successfully.",

            user: {
                _id: updatedUser._id,
                name: updatedUser.name,
                email: updatedUser.email,
                phone: updatedUser.phone || "",
                role: updatedUser.role,
                permissions: updatedUser.permissions || []
            }

        });

    }
    catch (error) {

        console.error("Update Profile Error:", error);


        // Handle duplicate email.
        if (error.code === 11000) {
            return res.status(409).json({
                status: "failed",
                message: "This email address is already registered."
            });
        }


        if (error.name === "ValidationError") {
            return res.status(400).json({
                status: "failed",
                message: error.message
            });
        }


        return res.status(500).json({
            status: "failed",
            message: "Unable to update account information."
        });

    }

};



// ============================================================
// CHANGE CURRENT LOGGED-IN USER PASSWORD
// ============================================================

exports.UpdatePassword = async (req, res) => {

    try {

        const { currentPassword, newPassword } = req.body || {};

        if (
            typeof currentPassword !== "string" ||
            typeof newPassword !== "string" ||
            !currentPassword ||
            !newPassword
        ) {
            return res.status(400).json({
                status: "failed",
                message: "Please provide your current and new passwords."
            });
        }


        // Match the password requirements in adminSchema.
        if (newPassword.length < 8) {
            return res.status(400).json({
                status: "failed",
                message: "New password must contain at least 8 characters."
            });
        }

        // bcrypt supports a maximum of 72 bytes.
        if (Buffer.byteLength(newPassword, "utf8") > 72) {
            return res.status(400).json({
                status: "failed",
                message: "New password must not exceed 72 bytes."
            });
        }


        // Retrieve the authenticated user's password.
        const user = await dbAdmin
            .findById(req.user._id)
            .select("+password");

        if (!user) {
            return res.status(404).json({
                status: "failed",
                message: "User account not found."
            });
        }


        // Support both bcrypt and legacy plaintext passwords.
        const isBcryptPassword =
            /^\$2[aby]\$\d{2}\$/.test(user.password || "");

        let passwordMatches = false;

        if (isBcryptPassword) {

            passwordMatches = await bcrypt.compare(
                currentPassword,
                user.password
            );

        } else {

            passwordMatches =
                currentPassword === user.password;

        }


        if (!passwordMatches) {
            return res.status(401).json({
                status: "failed",
                message: "Your current password is incorrect."
            });
        }


        // Prevent unnecessary password changes.
        if (isBcryptPassword) {

            const samePassword = await bcrypt.compare(
                newPassword,
                user.password
            );

            if (samePassword) {
                return res.status(400).json({
                    status: "failed",
                    message: "Your new password must be different."
                });
            }

        } else if (newPassword === user.password) {

            return res.status(400).json({
                status: "failed",
                message: "Your new password must be different."
            });

        }


        // Hash and save the new password.
        user.password = await bcrypt.hash(newPassword, 12);

        user.passwordChangedAt = new Date();

        await user.save();


        return res.status(200).json({
            status: "success",
            message: "Password changed successfully."
        });

    }
    catch (error) {

        console.error("Update Password Error:", error);

        return res.status(500).json({
            status: "failed",
            message: "Unable to change password."
        });

    }

};
