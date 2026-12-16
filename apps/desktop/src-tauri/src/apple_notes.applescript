-- Reads Apple Notes for Orbit's import (ADR 0086). Only reads: nothing is created, changed or
-- deleted. "list" gives the folders and their note ids, "read <note id>" gives one note.
-- ASCII 31 separates fields, 30 records, 29 the items inside a field.

on run argv
	if item 1 of argv is "list" then return my listFolders()
	return my readNote(item 2 of argv)
end run

on listFolders()
	set fieldMark to character id 31
	set itemMark to character id 29
	set foundFolders to {}
	with timeout of 600 seconds
		tell application "Notes"
			repeat with accountIndex from 1 to count of accounts
				tell account accountIndex
					repeat with theFolder in every folder
						set folderId to id of theFolder
						set folderName to name of theFolder
						set parentId to ""
						try
							set theContainer to container of theFolder
							if class of theContainer is folder then set parentId to id of theContainer
						end try
						try
							set noteIds to id of every note of theFolder
							set noteNames to name of every note of theFolder
							set end of foundFolders to my joined({"folder", folderId, parentId, folderName, my joined(noteIds, itemMark), my joined(noteNames, itemMark)}, fieldMark)
						on error errorText number errorNumber
							if errorNumber is -1743 then error errorText number errorNumber
							set end of foundFolders to my joined({"unread", folderId, parentId, folderName}, fieldMark)
						end try
					end repeat
				end tell
			end repeat
		end tell
	end timeout
	return my joined(foundFolders, character id 30)
end listFolders

on readNote(noteId)
	set itemMark to character id 29
	with timeout of 600 seconds
		tell application "Notes"
			set theNote to note id noteId
			set isLocked to false
			try
				set isLocked to password protected of theNote
			end try
			if isLocked then return "locked"
			set noteName to name of theNote
			set createdAt to creation date of theNote
			set changedAt to modification date of theNote
			set noteBody to body of theNote
			set foundAttachments to {}
			try
				repeat with theAttachment in (every attachment of theNote)
					set attachmentName to ""
					set attachmentLink to ""
					try
						set attachmentName to name of theAttachment
						if attachmentName is missing value then set attachmentName to ""
					end try
					try
						set attachmentLink to URL of theAttachment
						if attachmentLink is missing value then set attachmentLink to ""
					end try
					set end of foundAttachments to my joined({attachmentName, attachmentLink}, itemMark)
				end repeat
			end try
		end tell
	end timeout
	return my joined({"note", noteName, my localTime(createdAt), my localTime(changedAt), my joined(foundAttachments, character id 30), noteBody}, character id 31)
end readNote

on joined(theList, theMark)
	set previousMarks to AppleScript's text item delimiters
	set AppleScript's text item delimiters to theMark
	set theText to theList as text
	set AppleScript's text item delimiters to previousMarks
	return theText
end joined

on twoDigits(theNumber)
	return text -2 thru -1 of ("0" & (theNumber as integer))
end twoDigits

on localTime(theDate)
	set theDay to ((year of theDate) as integer as text) & "-" & my twoDigits(month of theDate as integer) & "-" & my twoDigits(day of theDate)
	return theDay & "T" & my twoDigits(hours of theDate) & ":" & my twoDigits(minutes of theDate) & ":" & my twoDigits(seconds of theDate)
end localTime
