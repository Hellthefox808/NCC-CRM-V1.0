import React from "react";
import {
  Edit3,
  QrCode,
  User,
  Shield,
  Lock,
  Building,
  Heart,
  ShieldCheck,
  FileCheck,
} from "lucide-react";
import { CadetProfile } from "@/types";

interface ProfileSectionProps {
  cadetProfile: CadetProfile;
  setIsEditingProfile: (val: boolean) => void;
  setShowIdCardModal: (val: boolean) => void;
}

export const ProfileSection: React.FC<ProfileSectionProps> = ({
  cadetProfile,
  setIsEditingProfile,
  setShowIdCardModal,
}) => {
  return (
    <div className="space-y-6">
      <div className="bg-card rounded-2xl border border-border p-6 shadow-xs space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-4">
          <div className="flex items-center space-x-4">
            {cadetProfile.photoUrl ? (
              <img
                src={cadetProfile.photoUrl}
                alt={cadetProfile.fullName}
                className="w-20 h-20 rounded-2xl object-cover border-2 border-primary shadow-md"
              />
            ) : (
              <div
                aria-hidden="true"
                className="w-20 h-20 rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white text-xl font-black flex items-center justify-center border-2 border-primary shadow-md shrink-0"
              >
                {cadetProfile.fullName
                  .trim()
                  .split(/\s+/)
                  .filter(Boolean)
                  .slice(0, 2)
                  .map((p) => p[0]?.toUpperCase() || "")
                  .join("") || "NC"}
              </div>
            )}
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-2xl font-black text-foreground">{cadetProfile.fullName}</h2>
                <span className="bg-primary text-primary-foreground font-black text-xs px-2.5 py-0.5 rounded-full uppercase">
                  {cadetProfile.rank}
                </span>
              </div>
              <p className="text-xs font-mono text-muted-foreground font-bold mt-1">
                Regimental No: {cadetProfile.regNo}
              </p>
              <p className="text-xs text-muted-foreground">
                {cadetProfile.coy} • {cadetProfile.sbuCourse}
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={() => setIsEditingProfile(true)}
              className="bg-secondary hover:bg-secondary/80 text-secondary-foreground border border-border font-bold px-4 py-2.5 rounded-xl text-xs flex items-center space-x-1.5 cursor-pointer shadow-xs"
            >
              <Edit3 className="w-4 h-4 text-primary" />
              <span>Edit Contact & Sizes</span>
            </button>
            <button
              type="button"
              onClick={() => setShowIdCardModal(true)}
              className="bg-primary hover:bg-primary/90 text-primary-foreground font-black px-4 py-2.5 rounded-xl text-xs flex items-center space-x-1.5 cursor-pointer shadow-xs"
            >
              <QrCode className="w-4 h-4" />
              <span>Print ID Card</span>
            </button>
          </div>
        </div>

        {/* Profile Grid Breakdown */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {/* Personal Info */}
          <div className="bg-muted/40 border border-border rounded-2xl p-5 space-y-3">
            <h3 className="font-extrabold text-foreground text-sm flex items-center space-x-2 border-b border-border pb-2">
              <User className="w-4 h-4 text-primary" />
              <span>Personal Details</span>
            </h3>
            <div className="space-y-1.5 text-xs text-foreground/90">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Full Name:</span>
                <span className="font-bold">{cadetProfile.fullName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Gender & Wing:</span>
                <span className="font-bold">{cadetProfile.gender}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Date of Birth:</span>
                <span className="font-bold">{cadetProfile.dob}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Blood Group:</span>
                <span className="font-bold text-red-600 dark:text-red-400">
                  {cadetProfile.bloodGroup}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Mobile Phone:</span>
                <span className="font-bold">{cadetProfile.mobile}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Email:</span>
                <span className="font-bold text-primary">{cadetProfile.email}</span>
              </div>
            </div>
          </div>

          {/* Official NCC Info (Read-only) */}
          <div className="bg-muted/40 border border-border rounded-2xl p-5 space-y-3">
            <h3 className="font-extrabold text-foreground text-sm flex items-center space-x-2 border-b border-border pb-2">
              <Shield className="w-4 h-4 text-foreground" />
              <span>NCC Official Information</span>
              <Lock className="w-3.5 h-3.5 text-muted-foreground ml-auto" />
            </h3>
            <div className="space-y-1.5 text-xs text-foreground/90">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Battalion Unit:</span>
                <span className="font-bold text-foreground">{cadetProfile.unit}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Company Unit:</span>
                <span className="font-bold">{cadetProfile.coy}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Group HQ:</span>
                <span className="font-bold">{cadetProfile.groupHQ}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Directorate:</span>
                <span className="font-bold">{cadetProfile.directorate}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Enrollment Batch:</span>
                <span className="font-bold text-emerald-700 dark:text-emerald-400">
                  {cadetProfile.batch}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Joining Year:</span>
                <span className="font-bold">{cadetProfile.joiningYear}</span>
              </div>
            </div>
          </div>

          {/* University Details */}
          <div className="bg-muted/40 border border-border rounded-2xl p-5 space-y-3">
            <h3 className="font-extrabold text-foreground text-sm flex items-center space-x-2 border-b border-border pb-2">
              <Building className="w-4 h-4 text-primary" />
              <span>University Credentials</span>
            </h3>
            <div className="space-y-1.5 text-xs text-foreground/90">
              <div className="flex justify-between">
                <span className="text-muted-foreground">University:</span>
                <span className="font-bold">Sarala Birla University</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">SBU Roll No:</span>
                <span className="font-mono font-bold text-foreground">
                  {cadetProfile.sbuRollNo}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Course / Branch:</span>
                <span className="font-bold">{cadetProfile.sbuCourse}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Year / Semester:</span>
                <span className="font-bold">{cadetProfile.sbuYear}</span>
              </div>
            </div>
          </div>

          {/* Physical Fitness & Medical */}
          <div className="bg-muted/40 border border-border rounded-2xl p-5 space-y-3">
            <h3 className="font-extrabold text-foreground text-sm flex items-center space-x-2 border-b border-border pb-2">
              <Heart className="w-4 h-4 text-red-500" />
              <span>Physical & Medical Parameters</span>
            </h3>
            <div className="space-y-1.5 text-xs text-foreground/90">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Height / Weight:</span>
                <span className="font-bold">
                  {cadetProfile.heightCm} cm / {cadetProfile.weightKg} kg
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">BMI Rating:</span>
                <span className="font-bold text-emerald-700 dark:text-emerald-400">
                  {cadetProfile.bmi}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Chest Circumference:</span>
                <span className="font-bold">{cadetProfile.chestCm}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Physical Test Score:</span>
                <span className="font-bold text-emerald-700 dark:text-emerald-400">
                  {cadetProfile.fitnessStatus}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Medical Fitness:</span>
                <span className="font-bold text-foreground">{cadetProfile.medicalRemarks}</span>
              </div>
            </div>
          </div>

          {/* Uniform Size Specifications */}
          <div className="bg-muted/40 border border-border rounded-2xl p-5 space-y-3">
            <h3 className="font-extrabold text-foreground text-sm flex items-center space-x-2 border-b border-border pb-2">
              <ShieldCheck className="w-4 h-4 text-primary" />
              <span>Uniform Size Specifications</span>
            </h3>
            <div className="space-y-1.5 text-xs text-foreground/90">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Beret Size:</span>
                <span className="font-bold">{cadetProfile.beretSize}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Khaki Shirt Size:</span>
                <span className="font-bold">{cadetProfile.shirtSize}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Trouser Waist:</span>
                <span className="font-bold">{cadetProfile.trouserWaist}"</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">DMS Boots Size:</span>
                <span className="font-bold">{cadetProfile.bootSize}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Hackle Color:</span>
                <span className="font-bold">{cadetProfile.hackleColor}</span>
              </div>
            </div>
          </div>

          {/* Document & Bank Account Verification */}
          <div className="bg-muted/40 border border-border rounded-2xl p-5 space-y-3">
            <h3 className="font-extrabold text-foreground text-sm flex items-center space-x-2 border-b border-border pb-2">
              <FileCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>DBT & Verified Documents</span>
            </h3>
            <div className="space-y-1.5 text-xs text-foreground/90">
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">Aadhaar Verification:</span>
                <span className="font-bold text-emerald-700 dark:text-emerald-400">Verified ✓</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">Bank Passbook (DBT):</span>
                <span className="font-bold text-emerald-700 dark:text-emerald-400">Verified ✓</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">Parent Consent Form:</span>
                <span className="font-bold text-emerald-700">Verified ✓</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-zinc-500">Bank Account No:</span>
                <span className="font-mono font-bold">{cadetProfile.accountNo}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-zinc-500">Bank IFSC:</span>
                <span className="font-mono font-bold">{cadetProfile.ifscCode}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
