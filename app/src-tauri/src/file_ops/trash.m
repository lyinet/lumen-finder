#import <Foundation/Foundation.h>

// A boolean delete API loses the URL chosen by Finder for colliding names.
// Report success separately from whether we can offer in-app undo.
int lumen_trash(const char *path, char *destination, size_t capacity) {
    @autoreleasepool {
        NSURL *source = [NSURL fileURLWithFileSystemRepresentation:path
                                                      isDirectory:NO
                                                    relativeToURL:nil];
        NSURL *result = nil;
        NSError *error = nil;
        if (![[NSFileManager defaultManager] trashItemAtURL:source
                                          resultingItemURL:&result
                                                     error:&error]) {
            return error.code == NSFileWriteNoPermissionError ? -1 : 0;
        }
        return [result getFileSystemRepresentation:destination maxLength:capacity] ? 1 : 2;
    }
}
