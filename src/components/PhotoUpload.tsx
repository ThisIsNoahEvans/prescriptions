import { useState, useRef, useEffect, ChangeEvent } from 'react';
import { getPrescriptionPhotoSizeError } from '../utils/prescriptionPhoto';

interface PhotoUploadProps {
  onPhotosChange: (files: File[]) => void;
  onSizeErrorChange: (error: string | null) => void;
  disabled?: boolean;
  maxPhotos?: number;
  existingPhotos?: number;
  resetKey?: number; // Key to force reset when form is cleared
}

interface SelectedPhoto {
  id: number;
  file: File;
  preview?: string;
  previewFailed?: boolean;
}

export function PhotoUpload({ onPhotosChange, onSizeErrorChange, disabled = false, maxPhotos = 5, existingPhotos = 0, resetKey = 0 }: PhotoUploadProps) {
  const [selectedPhotos, setSelectedPhotos] = useState<SelectedPhoto[]>([]);
  const nextPhotoId = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const prevResetKeyRef = useRef(resetKey);

  // Reset when resetKey changes
  useEffect(() => {
    if (resetKey !== prevResetKeyRef.current && resetKey > prevResetKeyRef.current) {
      setSelectedPhotos([]);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      prevResetKeyRef.current = resetKey;
    }
  }, [resetKey]);

  const handleFileSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    const sizeError = files.map(getPrescriptionPhotoSizeError).find(Boolean);
    if (sizeError) {
      onSizeErrorChange(sizeError);
      e.target.value = '';
      return;
    }
    const totalPhotos = existingPhotos + selectedPhotos.length + files.length;

    if (totalPhotos > maxPhotos) {
      alert(`Maximum ${maxPhotos} photos allowed. You already have ${existingPhotos} photo(s) and are trying to add ${files.length} more.`);
      return;
    }

    // Validate file types and sizes
    const validFiles: File[] = [];

    files.forEach((file) => {
      if (!file.type.startsWith('image/')) {
        alert(`${file.name} is not an image file.`);
        return;
      }
      validFiles.push(file);
    });

    if (validFiles.length === 0) return;

    onSizeErrorChange(null);
    const newPhotos = validFiles.map((file) => ({ id: nextPhotoId.current++, file }));
    setSelectedPhotos((current) => [...current, ...newPhotos]);
    onPhotosChange([...selectedPhotos.map(({ file }) => file), ...validFiles]);

    newPhotos.forEach(({ id, file }) => {
      const reader = new FileReader();
      reader.onload = () => {
        const preview = reader.result;
        if (typeof preview === 'string') {
          setSelectedPhotos((current) => current.map((photo) => photo.id === id ? { ...photo, preview } : photo));
        }
      };
      reader.onerror = () => {
        setSelectedPhotos((current) => current.map((photo) => photo.id === id ? { ...photo, previewFailed: true } : photo));
      };
      reader.readAsDataURL(file);
    });
  };

  const removePhoto = (id: number) => {
    const keepPhoto = (photo: SelectedPhoto) => photo.id !== id;
    setSelectedPhotos((current) => current.filter(keepPhoto));
    onPhotosChange(selectedPhotos.filter(keepPhoto).map(({ file }) => file));
  };

  const remainingSlots = maxPhotos - existingPhotos - selectedPhotos.length;

  return (
    <div className="space-y-3">
      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
        Medication Photos (Optional)
        {existingPhotos > 0 && (
          <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">
            ({existingPhotos} existing)
          </span>
        )}
      </label>

      {selectedPhotos.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 mb-3">
          {selectedPhotos.map(({ id, file, preview, previewFailed }, index) => previewFailed ? (
            <div key={id} className="space-y-2 break-words rounded-lg border border-gray-300 p-2 dark:border-gray-600">
              <p role="alert" className="text-sm text-red-700 dark:text-red-300">
                Could not load the preview for {file.name}.
              </p>
              <button
                type="button"
                onClick={() => removePhoto(id)}
                disabled={disabled}
                className="rounded text-sm font-medium text-red-700 underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50 dark:text-red-300 dark:focus-visible:outline-blue-400"
                aria-label={`Remove photo ${file.name}`}
              >
                Remove photo
              </button>
            </div>
          ) : preview && (
            <div key={id} className="relative group">
              <img
                src={preview}
                alt={`Preview ${index + 1}`}
                className="w-full h-24 object-cover rounded-lg border border-gray-300 dark:border-gray-600"
              />
              <button
                type="button"
                onClick={() => removePhoto(id)}
                disabled={disabled}
                className="absolute top-1 right-1 bg-red-500 text-white rounded-full w-6 h-6 flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 dark:focus-visible:outline-blue-400 transition-opacity text-xs hover:bg-red-600"
                aria-label="Remove photo"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {remainingSlots > 0 && (
        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            disabled={disabled}
            onChange={handleFileSelect}
            className="hidden"
          />
          <button
            type="button"
            disabled={disabled}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg shadow-sm text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 dark:focus-visible:outline-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <svg
              aria-hidden="true"
              className="w-5 h-5 mr-2"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
              />
            </svg>
            Add Photos ({remainingSlots} slot{remainingSlots !== 1 ? 's' : ''} remaining)
          </button>
        </div>
      )}

      {remainingSlots === 0 && (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Maximum {maxPhotos} photos reached.
        </p>
      )}
    </div>
  );
}

