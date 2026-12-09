const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Organization = require('../models/Organization');
const { generateUniqueKeys } = require('../utils/generateKey');

const signToken = (user) =>
  jwt.sign({ id: user._id }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d'
  });

// The shape the frontend already expects: a flat user object plus a token.
const authPayload = (user, extra = {}) => ({
  _id: user._id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  status: user.status,
  organizationId: user.organizationId,
  organizationName: user.organizationName,
  department: user.department,
  designation: user.designation,
  qualification: user.qualification,
  expertise: user.expertise,
  experience: user.experience,
  token: signToken(user),
  ...extra
});

const normaliseKey = (key) => String(key || '').trim().toUpperCase();

const findOrganizationByKey = (key, type) =>
  Organization.findOne(
    type === 'Trainer' ? { trainerAccessKey: normaliseKey(key) } : { traineeAccessKey: normaliseKey(key) }
  );

// POST /api/auth/admin-register
// Creates the organization (with its two access keys) and its first Admin.
const adminRegister = async (req, res) => {
  const {
    name,
    email,
    phone,
    password,
    organizationName,
    organizationType,
    officialEmail,
    officialPhone,
    address,
    city,
    state,
    country,
    department
  } = req.body;

  if (!name || !email || !password || !organizationName || !officialEmail) {
    return res.status(400).json({
      success: false,
      message: 'Name, email, password, organization name and official email are required.'
    });
  }

  const existingOrg = await Organization.findOne({ officialEmail: normaliseKey(officialEmail) });
  if (existingOrg) {
    return res.status(409).json({ success: false, message: 'An organization with this official email already exists.' });
  }

  const existingUser = await User.findOne({ email: normaliseKey(email) });
  if (existingUser) {
    return res.status(409).json({ success: false, message: 'Email already registered.' });
  }

  const keys = generateUniqueKeys();
  const organization = await Organization.create({
    name: organizationName,
    organizationType,
    officialEmail: normaliseKey(officialEmail),
    phone: officialPhone,
    address,
    city,
    state,
    country,
    traineeAccessKey: keys.traineeKey,
    trainerAccessKey: keys.trainerKey
  });

  const user = await User.create({
    name,
    email: normaliseKey(email),
    phone,
    password,
    role: 'Admin',
    status: 'active',
    organizationId: organization._id,
    organizationName: organization.name,
    department
  });

  organization.createdBy = user._id;
  await organization.save();

  const extra = {
    traineeKey: organization.traineeAccessKey,
    trainerKey: organization.trainerAccessKey,
    traineeAccessKey: organization.traineeAccessKey,
    trainerAccessKey: organization.trainerAccessKey
  };

  return res.status(201).json({ success: true, data: authPayload(user, extra) });
};

// POST /api/auth/trainee-register
// Registers a Trainee under an organization using the trainee access key.
const traineeRegister = async (req, res) => {
  const { name, email, phone, password, accessKey, department, designation } = req.body;

  if (!name || !email || !password || !accessKey) {
    return res.status(400).json({
      success: false,
      message: 'Name, email, password and access key are required.'
    });
  }

  const organization = await findOrganizationByKey(accessKey, 'Trainee');
  if (!organization) {
    return res.status(404).json({ success: false, message: 'Invalid or expired trainee access key.' });
  }

  const existingUser = await User.findOne({ email: normaliseKey(email) });
  if (existingUser) {
    return res.status(409).json({ success: false, message: 'Email already registered.' });
  }

  const user = await User.create({
    name,
    email: normaliseKey(email),
    phone,
    password,
    role: 'Trainee',
    status: 'active',
    organizationId: organization._id,
    organizationName: organization.name,
    department,
    designation
  });

  return res.status(201).json({ success: true, data: authPayload(user) });
};

// POST /api/auth/trainer-apply
// Trainer submits application with documents; status = pending until Admin approves.
const trainerApply = async (req, res) => {
  const { name, email, phone, password, accessKey, department, designation, qualification, expertise, experience, professionalBio } = req.body;
  const files = req.files || {};

  if (!name || !email || !password || !accessKey) {
    return res.status(400).json({
      success: false,
      message: 'Name, email, password and access key are required.'
    });
  }

  const organization = await findOrganizationByKey(accessKey, 'Trainer');
  if (!organization) {
    return res.status(404).json({ success: false, message: 'Invalid or expired trainer access key.' });
  }

  const existingUser = await User.findOne({ email: normaliseKey(email) });
  if (existingUser) {
    return res.status(409).json({ success: false, message: 'Email already registered.' });
  }

  const trainerDocuments = {};
  const allowedFields = ['qualificationProof', 'experienceProof', 'identityProof'];

  for (const field of allowedFields) {
    if (files[field] && files[field][0]) {
      const file = files[field][0];
      trainerDocuments[field] = {
        fileName: file.originalname,
        mimeType: file.mimetype,
        size: file.size,
        data: file.buffer
      };
    }
  }

  const user = await User.create({
    name,
    email: normaliseKey(email),
    phone,
    password,
    role: 'Trainer',
    status: 'pending',
    organizationId: organization._id,
    organizationName: organization.name,
    department,
    designation,
    qualification,
    expertise: Array.isArray(expertise) ? expertise : (expertise ? expertise.split(',').map(e => e.trim()) : []),
    experience,
    professionalBio,
    trainerDocuments
  });

  return res.status(201).json({ success: true, data: { user: { _id: user._id, email: user.email, status: user.status } } });
};

// POST /api/auth/trainer-resubmit
// Trainer resubmits application after Admin requests changes.
const trainerResubmit = async (req, res) => {
  const { name, email, phone, password, department, designation, qualification, expertise, experience, professionalBio } = req.body;
  const files = req.files || {};

  const user = await User.findOne({ email: normaliseKey(email) });
  if (!user) {
    return res.status(404).json({ success: false, message: 'Trainer application not found for this email.' });
  }

  if (user.role !== 'Trainer') {
    return res.status(403).json({ success: false, message: 'Only trainer applications can be resubmitted.' });
  }

  if (user.status !== 'changes_requested') {
    return res.status(400).json({ success: false, message: 'Application can only be resubmitted when changes are requested.' });
  }

  user.name = name || user.name;
  user.phone = phone || user.phone;
  user.department = department || user.department;
  user.designation = designation || user.designation;
  user.qualification = qualification || user.qualification;
  user.expertise = Array.isArray(expertise) ? expertise : (expertise ? expertise.split(',').map(e => e.trim()) : user.expertise);
  user.experience = experience || user.experience;
  user.professionalBio = professionalBio || user.professionalBio;

  const allowedFields = ['qualificationProof', 'experienceProof', 'identityProof'];
  for (const field of allowedFields) {
    if (files[field] && files[field][0]) {
      const file = files[field][0];
      user.trainerDocuments[field] = {
        fileName: file.originalname,
        mimeType: file.mimetype,
        size: file.size,
        data: file.buffer
      };
    }
  }

  user.status = 'pending';
  user.trainerReview = {};
  await user.save();

  return res.json({ success: true, data: { user: { _id: user._id, email: user.email, status: user.status } } });
};

// POST /api/auth/validate-key
// Validates an access key and returns organization info.
const validateKey = async (req, res) => {
  const { accessKey, type } = req.body;
  if (!accessKey || !type) {
    return res.status(400).json({ success: false, message: 'Access key and type are required.' });
  }

  const organization = await findOrganizationByKey(accessKey, type);
  if (!organization) {
    return res.status(404).json({ success: false, message: 'Invalid or expired access key.' });
  }

  return res.json({
    success: true,
    data: {
      organizationName: organization.name,
      organizationType: organization.organizationType,
      city: organization.city,
      state: organization.state,
      country: organization.country
    }
  });
};

// POST /api/auth/login
// Authenticates user and returns JWT + user profile.
const login = async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ success: false, message: 'Email and password are required.' });
  }

  const user = await User.findOne({ email: normaliseKey(email) });
  if (!user) {
    return res.status(401).json({ success: false, message: 'Invalid credentials.' });
  }

  if (user.isDeleted) {
    return res.status(401).json({ success: false, message: 'Account not found.' });
  }

  const isMatch = await user.matchPassword(password);
  if (!isMatch) {
    return res.status(401).json({ success: false, message: 'Invalid credentials.' });
  }

  if (user.status === 'pending') {
    return res.status(403).json({
      success: false,
      status: 'pending',
      message: 'Your Trainer application is under review. You will be notified once approved.'
    });
  }

  if (user.status === 'changes_requested') {
    return res.status(403).json({
      success: false,
      status: 'changes_requested',
      message: user.rejectionReason ? `Your Trainer application needs changes. Reason: ${user.rejectionReason}` : 'Your Trainer application needs changes before it can be approved.'
    });
  }

  if (user.status === 'rejected') {
    return res.status(403).json({
      success: false,
      status: 'rejected',
      message: user.role === 'Trainer'
        ? (user.rejectionReason ? `Your Trainer application was rejected. Reason: ${user.rejectionReason}` : 'Your Trainer application was rejected.')
        : 'Your account was rejected.'
    });
  }

  if (user.status === 'suspended') {
    return res.status(403).json({ success: false, message: 'Your account has been suspended by your organization administrator.' });
  }

  if (user.status !== 'active') {
    return res.status(403).json({ success: false, message: 'Your account is not active yet.' });
  }

  const extra = {};
  if (user.role === 'Admin' && user.organizationId) {
    const organization = await Organization.findById(user.organizationId);
    if (organization) {
      extra.traineeKey = organization.traineeAccessKey;
      extra.trainerKey = organization.trainerAccessKey;
      extra.traineeAccessKey = organization.traineeAccessKey;
      extra.trainerAccessKey = organization.trainerAccessKey;
    }
  }

  return res.json({ success: true, data: authPayload(user, extra) });
};

// GET /api/auth/me
const me = async (req, res) => {
  const extra = {};

  if (req.user.role === 'Admin' && req.user.organizationId) {
    const organization = await Organization.findById(req.user.organizationId);
    if (organization) {
      extra.traineeKey = organization.traineeAccessKey;
      extra.trainerKey = organization.trainerAccessKey;
    }
  }

  return res.json({ success: true, data: { ...authPayload(req.user, extra) } });
};

// POST /api/auth/demo-login { role: 'Trainee' | 'Trainer' | 'Admin' }
const demoLogin = async (req, res) => {
  const requestedRole = req.body.role || 'Trainee';
  const role = ['Admin', 'Trainer', 'Trainee'].includes(requestedRole) ? requestedRole : 'Trainee';

  // 1. Ensure Demo Organization exists
  let org = await Organization.findOne({ officialEmail: 'demo.admin@moes.gov.in' });
  if (!org) {
    org = await Organization.findOne({ name: 'Ministry of Earth Sciences (Demo)' });
  }

  if (!org) {
    org = await Organization.create({
      name: 'Ministry of Earth Sciences (Demo)',
      organizationType: 'Government',
      officialEmail: 'demo.admin@moes.gov.in',
      phone: '+91-11-2436-3800',
      address: '12-14 Mahadev Road, Prithvi Bhavan',
      city: 'New Delhi',
      state: 'Delhi',
      country: 'India',
      traineeAccessKey: 'CC-TRN-DEMO1',
      trainerAccessKey: 'CC-TNR-DEMO1'
    });
  }

  // 2. Ensure Demo Users exist
  let admin = await User.findOne({ email: 'demo.admin@moes.gov.in' });
  if (!admin) {
    admin = await User.create({
      name: 'Demo Administrator',
      email: 'demo.admin@moes.gov.in',
      password: 'demopassword123',
      phone: '+91 90000 00000',
      role: 'Admin',
      status: 'active',
      organizationId: org._id,
      organizationName: org.name,
      department: 'Administration'
    });
    org.createdBy = admin._id;
    await org.save();
  }

  let trainer = await User.findOne({ email: 'demo.trainer@moes.gov.in' });
  if (!trainer) {
    trainer = await User.create({
      name: 'Dr. Ananya Krishnan (Demo)',
      email: 'demo.trainer@moes.gov.in',
      password: 'demopassword123',
      phone: '+91 98765 11111',
      role: 'Trainer',
      status: 'active',
      organizationId: org._id,
      organizationName: org.name,
      department: 'Oceanography',
      designation: 'Senior Scientist',
      qualification: 'Ph.D. in Marine Sciences',
      expertise: ['Marine Biology', 'Data Analytics', 'GIS'],
      experience: '5-10',
      professionalBio: 'Senior scientist specialising in marine ecology and data-driven research.'
    });
  }

  let trainee = await User.findOne({ email: 'demo.trainee@moes.gov.in' });
  if (!trainee) {
    trainee = await User.create({
      name: 'Anita Trainee (Demo)',
      email: 'demo.trainee@moes.gov.in',
      password: 'demopassword123',
      phone: '+91 99000 22222',
      role: 'Trainee',
      status: 'active',
      organizationId: org._id,
      organizationName: org.name,
      department: 'Climate Research',
      designation: 'Research Analyst',
      qualification: 'M.Sc. Environmental Science'
    });
  }

  // 3. Ensure Demo Courses & Announcements exist
  const Course = require('../models/Course');
  const Announcement = require('../models/Announcement');

  const courseCount = await Course.countDocuments({ organization: org._id });
  if (courseCount === 0) {
    await Course.create({
      title: 'Introduction to Marine Biology',
      shortDescription: 'An overview of marine ecosystems and biodiversity.',
      description: 'This course covers the fundamentals of marine biology including ocean zones, marine organisms, and ecosystem dynamics.',
      category: 'Biology',
      difficulty: 'Beginner',
      estimatedDuration: '8 hours',
      learningObjectives: ['Understand ocean zones', 'Identify key marine organisms', 'Explain ecosystem dynamics'],
      skills: ['Marine Biology', 'Research', 'Data Analysis'],
      trainer: trainer._id,
      organization: org._id,
      status: 'published',
      publishedAt: new Date(),
      modules: [
        {
          title: 'Ocean Zones & Ecosystems',
          description: 'Overview of ocean depth zones.',
          order: 1,
          lessons: [
            {
              title: 'Introduction to Ocean Zones',
              description: 'The five major ocean zones and their characteristics.',
              type: 'link',
              externalUrl: 'https://oceanservice.noaa.gov/facts/oceanzones.html',
              order: 1
            }
          ]
        }
      ]
    });

    await Course.create({
      title: 'GIS & Remote Sensing Fundamentals',
      shortDescription: 'Practical introduction to geographic information systems.',
      description: 'Learn the basics of GIS data collection, analysis, and remote sensing technology for environmental monitoring.',
      category: 'Technology',
      difficulty: 'Intermediate',
      estimatedDuration: '12 hours',
      learningObjectives: ['Set up a GIS project', 'Interpret satellite imagery', 'Perform spatial analysis'],
      skills: ['GIS', 'Remote Sensing', 'Data Analysis'],
      trainer: trainer._id,
      organization: org._id,
      status: 'published',
      publishedAt: new Date(),
      modules: [
        {
          title: 'GIS Fundamentals',
          description: 'Core concepts and tools.',
          order: 1,
          lessons: [
            {
              title: 'What is GIS?',
              type: 'link',
              externalUrl: 'https://www.esri.com/en-us/what-is-gis/overview',
              order: 1
            }
          ]
        }
      ]
    });
  }

  const annCount = await Announcement.countDocuments({ organization: org._id });
  if (annCount === 0) {
    await Announcement.create({
      organization: org._id,
      organizationName: org.name,
      createdBy: admin._id,
      createdByName: admin.name,
      title: 'Demo Environment Active',
      message: 'Welcome to the Capacity Connect Demo Environment! You are viewing sample organizational data.',
      audience: 'all',
      type: 'important',
      priority: 'Important'
    });
  }

  // Select target user by role
  const targetUser = role === 'Admin' ? admin : role === 'Trainer' ? trainer : trainee;

  const extra = { isDemo: true };
  if (role === 'Admin') {
    extra.traineeKey = org.traineeAccessKey;
    extra.trainerKey = org.trainerAccessKey;
    extra.traineeAccessKey = org.traineeAccessKey;
    extra.trainerAccessKey = org.trainerAccessKey;
  }

  return res.json({
    success: true,
    message: `Signed in as Demo ${role}`,
    data: authPayload(targetUser, extra)
  });
};

module.exports = { adminRegister, traineeRegister, trainerApply, trainerResubmit, validateKey, login, me, demoLogin };